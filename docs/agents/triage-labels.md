# Triage Labels

The skills speak in terms of five canonical triage roles, and the plan Stage can use a sixth, optional one. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

The optional sixth role marks an issue that waits for a person's temporary decision:

| Label in mattpocock/skills | Label in our tracker | Meaning                                                                 |
| -------------------------- | -------------------- | ----------------------------------------------------------------------- |
| `needs-decision`           | not set              | A plan needs an approval or a split decision before the agent can start |

The plan Stage's `needs_decision_label` input is empty by default, so a five-role configuration keeps working unchanged. Setting it is what turns the role on. It is the triage label for the normal workflow, a different label from the Factory's `factory:needs-decision` lifecycle state ([labels](../factory/labels.md)): the Stage never sets, removes or reads a `factory:*` label, and refuses one as a role.

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

In the issue-triggered pipeline, adding `agent:plan` starts the [Plan Stage](../plan-implement-review.md#plan-outcomes). It publishes one current summary on the issue ([the summary](../factory/plan.md#the-issue-summary)) and sets the triage role for the plan's [eligibility outcome](../factory/plan.md#implementation-eligibility):

| Outcome                                                    | Added                     | Removed                                                         |
| ---------------------------------------------------------- | ------------------------- | --------------------------------------------------------------- |
| `eligible`                                                 | `ready-for-agent`         | `needs-triage`, `needs-info`, `needs-decision`                  |
| questions, or `clarification_required`                     | `needs-info`              | `needs-triage`, `ready-for-agent`, `needs-decision`             |
| `approval_required`, `split_required`                      | `needs-decision` (if set) | `needs-triage`, `needs-info`, `ready-for-agent` (with the role) |
| `ineligible` and the plan must be redone (no valid header) | nothing                   | `ready-for-agent`                                               |
| `ineligible` and only a person can do the work             | `ready-for-human`         | `ready-for-agent`, `needs-decision`                             |

Without the `needs-decision` role, an approval or a split adds nothing and only removes a stale `ready-for-agent`. A role whose input is empty is left alone. If the issue already has `ready-for-human` or `wontfix`, none of its triage labels change: a person's choice stands, except a `ready-for-human` the plan Stage itself set for the previous plan (the first lines of its summary say a person implements the work). Only an eligible plan clears that one. For any other result, including questions, every label on such an issue stays as it is.

Edit the "Label in our tracker" column to match whatever vocabulary you actually use.
