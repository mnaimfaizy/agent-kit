// The one object the normal path's publisher imports from the generated runtime
// bundle (.github/agent-runtime/plan-evaluate.mjs): the shared evaluator, the
// summary and the triage mapping, so that publisher carries no copy of them.

import { acceptanceCriteria } from "../factory/checks/plan-header.mjs";
import { evaluateResultBytes } from "./summary-result.mjs";
import {
  historyOf,
  initialProgress,
  parseProgress,
  renderQuestionsSummary,
  renderSummary,
  revisionOf,
  withProgress,
} from "./summary.mjs";
import { protectedLabels, refuseRoles, triageChange } from "./triage.mjs";

export const planRuntime = Object.freeze({
  acceptanceCriteria,
  evaluatePlanResult: evaluateResultBytes,
  historyOf,
  initialProgress,
  parseProgress,
  protectedLabels,
  refuseRoles,
  renderQuestionsSummary,
  renderSummary,
  revisionOf,
  triageChange,
  withProgress,
});
