---
status: accepted
---

# CI recovery separates failure evidence from repair authority

The same failing test can reveal a regression in a pull request, a defect already on its base or an unavailable service. Classifying a failure by the job that reported it could send a repair to the wrong branch. Record the category and origin of each finding separately, and require evidence before automatically applying a correction.

## Select checks and collect evidence

During adoption, discover workflows and recommend candidates for the Consumer to confirm. The Consumer selects eligible workflows and may narrow the selection to individual jobs. Job policy takes precedence over workflow policy, which takes precedence over repository policy. None can relax mandatory safeguards.

Before calling a model, compare recent base results, recurring failure signatures, earlier repairs and known infrastructure problems. If independent evidence points to a shared cause, investigate it once and link affected pull requests. Recheck each pull request independently before reporting recovery.

## Limit evidence at the trust boundary

All unattended runs use the Launcher and [existing sandbox isolation](0047-setup-runs-in-a-container-of-its-own-and-the-agent-starts-in-a-fresh-one.md). A trusted collector selects evidence for the isolated agent. Independent verification uses commands approved by trusted repository configuration. Never take commands from logs. Never forward publishing credentials, deployment secrets or original workflow secrets to the agent. Use a separately configured isolated test environment when necessary, or escalate. The [trusted publisher](0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md) checks authority, scope, branch identity, patch integrity and verification independently.

Default to `metadata` with check names, statuses and safe links. The Consumer must opt into `sanitised` to send bounded excerpts to a model. In `local-only` mode, detailed evidence stays within an approved local execution and model environment.

Use one sanitiser across normal recovery, Orchestrate and Factory. Extract relevant failed steps, normalise malformed output, strip terminal control sequences, redact credentials and mark the result as untrusted. Prioritise the first relevant error and surrounding context over repeated traces. Omit any excerpt whose sanitisation is uncertain, continue with safe evidence and report gaps or truncation.

Default to 10 failed jobs per investigation, five failed steps per job, 100 lines per step, 1,000 characters per line and 64 KiB of sanitised log evidence in total. Consumers may adjust these limits within safety ceilings.

Apply the Public-log rule to sensitive CI evidence. Keep sensitive details out of Actions logs, artifacts and public issues or pull requests. Keep raw logs out of persistent Factory briefs. A sanitised excerpt is not a sensitive detail: anyone who can read the repository can already read its raw logs, so the Factory may hand one to the agent as a data file in a workflow artifact, but never in a brief or a note. Route suspected security findings through the security response process.

## Retain only what later decisions need

Keep no additional persistent copy of raw logs. Sanitised excerpts last only for the current execution: the Factory's ci-repair hand-over artifact (`agent-kit-ci-repair-plan`), which carries them, expires after one day, GitHub's shortest retention. Remove temporary verification workspaces afterwards. Keep failure signatures for 90 days by default, incident history in GitHub issues and sanitised recovery records under the [Run Record policy](0021-run-records-go-to-a-private-sink-and-raw-folders-only-to-an-expiring-bucket.md).

For [deferred publication](0068-pull-request-ci-recovery-publishes-the-approved-patch-once.md), retain the exact patch, digest, starting commit, authorised scope, verification outcome and expiry in approved Consumer storage or a suitably restricted artifact. Retain it only until proposal expiry, 24 hours by default. Without secure storage, offer suggestions without deferred automatic publication.

Diagnosis can begin when a check fails. Group relevant failures on the same commit into one CI repair round, waiting for checks to finish up to a configurable limit. A timeout supplies no evidence that a pending check passed.

## Classify each finding

All providers and Harnesses use the same categories. A run may have multiple findings.

- Use `format`, `lint`, `type`, `build`, `test`, `contract` or `documentation` for the affected validation.
- Use `dependency`, `configuration`, `flaky`, `infrastructure`, `permissions` or `security` when the evidence identifies one of those problems.
- Use `unknown` when the evidence does not support a category.

Record origin independently as `introduced`, `inherited`, `external` or `unknown`. Route an inherited failure to default-branch recovery only after confirming it on the current default branch.

## Verify the remedy

Automatic application requires reproduction or equivalent deterministic evidence, such as a formatter's exact correction. Otherwise the agent may explain or suggest a change, and publication requires human approval. Verify the correction against the original failure, run the applicable broader checks and require fresh CI on the corrected commit.

Monitoring alone cannot rerun jobs. Require both recovery enablement and explicit retry permission. With evidence of a transient failure, allow one retry by default. The limit is configurable. Retry on the same commit only when the job and every dependent job that would run again are safe to repeat without side effects.

Record a pass on retry separately from a code correction. It indicates possible instability. Keep failure history and optionally open or update one tracking issue per recurring signature at a configurable threshold. The first release excludes automatic quarantine, test disabling and statistical prediction.
