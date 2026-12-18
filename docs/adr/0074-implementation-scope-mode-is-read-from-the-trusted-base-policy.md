---
status: accepted
---

# Implementation scope mode is read from the trusted base policy

Implementation used to refuse workflows, instruction files, skills and the runtime for every Consumer, so Agent-kit could not supervise a change to itself. The refusal is now a **scope mode**, chosen by the Consumer and read from the default branch's tip, never from the branch a plan changes.

| Mode         | What it permits                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `restricted` | Ordinary source. The default, and the only mode when no policy file exists. Sensitive paths are refused at plan time and at publication.                       |
| `supervised` | Ordinary source, and sensitive paths under a grant for the plan revision and scope ([ADR 0064](0064-implementation-approval-resumes-one-plan-revision.md)).    |
| `custom`     | As `supervised`, inside the Consumer's own `scope_paths`. A path outside them is refused whatever the grant, and the Consumer may add approval-required paths. |

**Sensitive paths** are workflows, local actions, the Kit-owned `.github/` folders, `CODEOWNERS`, instruction files and skills. A policy's `approval_required_paths` only adds to them. **Refused in every mode** are secrets, `.git`, submodules, and what runs on checkout or an agent's start: git hooks, `.husky/`, MCP config, the settings and hooks of every harness. No scope grants them, and agent execution stays in the sandbox with no credential.

The policy file is `.github/agent-kit/implementation.json`. A file that exists and is not valid refuses every automated change, as for [CI recovery policy](0072-consumers-control-ci-recovery-from-the-trusted-base.md), rather than guessing its author's meaning.

## A diff cannot approve itself

The policy file is itself sensitive, so a plan that edits it is refused in restricted mode and needs a grant in the others. Whatever it says, the evaluation of that plan reads the base's file: a change takes effect only once it is on the default branch. A grant is bound to the revision, the scope digest **and** the policy's mode, scope and approval-required paths, so a grant made under one policy covers nothing under another, and an old grant never covers new scope.

## The platform must be able to publish

A workflow file can only be pushed by a token with the `workflows` permission, which the job token never has. A policy that allows workflow changes must declare `can_push_workflows`, and the publish job then asks the Consumer's GitHub App for that permission and fails before any push if the App lacks it. A plan that names a workflow without the declaration is `ineligible`, with the limitation explained, before implementation. The publish job refuses a path the mode, the scope, the grant or the token does not cover, and a Factory build, which carries no grant to publication, publishes no sensitive path.

## Merge authority is unchanged

A scope mode decides what the agent may propose. Risk, evidence and the human merge gate for sensitive paths are exactly as before, and Agent-kit's own Callers stay `restricted` until restricted mode has been exercised.
