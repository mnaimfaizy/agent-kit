// The sweep's one question to the reporting policy. The bundler joins this
// module, and what it imports, in a scope of its own, because their names
// clash with the sweep's.
// See ADR 0075

import { readPolicyAt } from "../../security/policy-at.mjs";
import { readReportingPolicy } from "../../security/reporting-policy.mjs";

/**
 * What the reporting policy at `commit` asks for. Anything but a missing or a
 * valid policy is `unreadable`, a failed Git command included.
 * @param {{ runner: import("../../exec.mjs").Runner, root: string, commit: string }} opts
 * @returns {"absent" | "private" | "confidential" | "unreadable"}
 */
export function deliveryAt({ runner, root, commit }) {
  try {
    const policy = readPolicyAt({ runner, root, commit });
    if (policy.state === "absent") return "absent";
    if (policy.state !== "present") return "unreadable";
    const { doc } = readReportingPolicy(policy.text);
    return ["private", "confidential"].includes(doc?.delivery) ? doc.delivery : "unreadable";
  } catch {
    return "unreadable";
  }
}
