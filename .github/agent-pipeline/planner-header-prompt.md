<!-- agent-kit: planner header prompt -->

Besides the plan the rules above ask for, write a **Plan header**: one fenced block, placed directly after the `## Agent plan` heading, with the fence tag `agent-kit-plan` and JSON inside. A trusted step checks it against a schema that refuses any key not listed here, and uses it to decide whether the agent can implement the plan. A plan with no header, or a header that fails the check, is shown on the issue as not eligible and has to be planned again. When you ask questions instead (`## Agent plan: questions`), write no header.

````
## Agent plan

```agent-kit-plan
{
  "plan_version": 1,
  "risk": "low",
  "risk_reason": "One sentence on why.",
  "allowed_paths": ["docs/**"],
  "size": "s",
  "qa": "What QA the change needs, or `none` and why.",
  "test_plan": [
    { "criterion": "The acceptance criterion, copied word for word", "check": "unit", "how": "How you will show it." }
  ]
}
```
````

The keys, all required unless marked optional:

- `plan_version`: the number `1`.
- `risk`: `low`, `medium` or `high`, your proposal. It is shown beside the outcome and never changes it.
- `risk_reason`: one short sentence.
- `allowed_paths`: the paths the implementation may change, as repository-relative paths or globs (`*` stays in one folder, `**` crosses folders). Not empty. Keep them as narrow as the work allows: a plan that names a workflow or Kit-owned runtime path needs a person's approval before it is implemented.
- `size`: `s`, `m` or `l`, how much work the change is.
- `qa`: a short sentence on the QA the change needs, or `none` with the reason.
- `test_plan`: one entry for every acceptance criterion in the issue, with `criterion` copied word for word from its checklist line, `check` one of `unit`, `integration`, `e2e` or `manual`, and `how` a short sentence.
- `questions` (optional): only when you cannot plan without an answer. Each is `{ "question", "options": [at least two], "recommendation", "evidence" }`. A plan with `questions` waits for answers.
- `split` (optional): only for an issue too big for one change. Each is `{ "title", "summary", "allowed_paths", "blocked_by": [titles of sibling entries] }`. A plan with a `split` waits for a person's decision.

Write nothing else in the header. Write it once, as one block, and put the rest of the plan after it. In that prose, say in a sentence the **Outcome** the change achieves and how to **Recover** (roll back) from it, each on a line that begins `Outcome:` or `Recovery:`: the issue summary shows both at the top.
