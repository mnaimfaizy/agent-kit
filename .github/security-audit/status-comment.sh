#!/usr/bin/env bash
# The one status comment of a security audit: posted when the run starts (Stage,
# harness, run link), edited to the outcome at the end. The kit writes every
# word: no agent text, no number, one of four fixed phrases for the bare result,
# since a count or severity beside a public pull request names a vulnerability.
#
# Usage: status-comment.sh start | finish <comment-id>
# Environment: GH_TOKEN, GITHUB_REPOSITORY, PR, HARNESS, RUN_URL; on finish
# STAGE_CODE, PUBLISHED, RESULT (clean, fixed, suggest; anything else is held).
set -euo pipefail

MODE="${1:?start or finish}"

case "${HARNESS:-}" in
  claude-code | codex | gemini | antigravity | opencode | cursor) ;;
  *)
    echo "Status comment: the harness is not a known one." >&2
    exit 1
    ;;
esac

body() {
  # Single quotes on purpose: the backticks are Markdown.
  # shellcheck disable=SC2016
  printf '**Agent-kit security audit** · harness `%s` · [run](%s)\n\nStatus: %s' "$HARNESS" "${RUN_URL:?}" "$1"
}

outcome() {
  case "${PUBLISHED:-}" in
    success)
      case "${RESULT:-}" in
        clean) echo "completed: passed. Any findings are in the private draft advisory." ;;
        fixed) echo "completed: a fix was written; it is pushed to this pull request or posted as review suggestions next." ;;
        suggest) echo "completed: a fix was written for a person to apply; it is posted as review suggestions next." ;;
        *) echo "completed: held for a maintainer. Details are in the private draft advisory." ;;
      esac
      ;;
    failure) echo "failed: the report could not be filed. See the run." ;;
    *)
      case "${STAGE_CODE:-}" in
        3) echo "stopped at a limit before it completed. See the run." ;;
        *) echo "failed: no report was filed. See the run." ;;
      esac
      ;;
  esac
}

case "$MODE" in
  start)
    if ! [[ "${PR:-}" =~ ^[0-9]+$ ]]; then
      echo "Status comment: pr_number is not a pull request number; none is posted."
      exit 0
    fi
    if ! id="$(gh api "repos/${GITHUB_REPOSITORY}/issues/${PR}/comments" -f "body=$(body running.)" --jq .id 2>/dev/null)" ||
      ! [[ "$id" =~ ^[0-9]+$ ]]; then
      echo "::notice title=No status comment::The status comment could not be posted; the audit goes on."
      exit 0
    fi
    echo "comment_id=$id" >> "${GITHUB_OUTPUT:?}"
    ;;
  finish)
    id="${2:?comment id}"
    [[ "$id" =~ ^[0-9]+$ ]] || { echo "Status comment: not a comment id." >&2; exit 1; }
    if ! gh api -X PATCH "repos/${GITHUB_REPOSITORY}/issues/comments/${id}" -f "body=$(body "$(outcome)")" > /dev/null 2>&1; then
      echo "::notice title=Status comment not updated::The status comment could not be edited to the outcome."
    fi
    ;;
  *)
    echo "Usage: status-comment.sh start | finish <comment-id>" >&2
    exit 2
    ;;
esac
