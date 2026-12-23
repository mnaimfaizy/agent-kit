#!/usr/bin/env bash
# Publish a security-audit report as a draft repository Security Advisory (private until published).
# Always creates a draft for full audits (including clean runs) so maintainers can see what the
# agent produced. Finding bodies and CLI transcripts must NEVER be printed to public Actions logs.
#
# Usage: publish-draft-advisory.sh <report.md> [cli-log] [session.md] [empty-report]
# With `empty-report`, the agent wrote no report: file a draft marked as a failed
# run whose body is the session transcript, so the maintainer can see why.
# The vulnerability package name defaults to the repository name. Set SECURITY_AUDIT_PACKAGE to override.
set -euo pipefail

REPORT="${1:?report file required}"
CLI_LOG="${2:-}"
SESSION="${3:-}"
RUN_STATUS="${4:-}"

if [ "$RUN_STATUS" != "empty-report" ] && [ ! -f "$REPORT" ]; then
  echo "missing report: $REPORT" >&2
  exit 1
fi

OWNER="${GITHUB_REPOSITORY%/*}"
REPO="${GITHUB_REPOSITORY#*/}"
PACKAGE="${SECURITY_AUDIT_PACKAGE:-$REPO}"
DATE="$(date -u +%Y-%m-%d)"
RUN_URL="${SECURITY_AUDIT_RUN_URL:-}"
MODE="${SECURITY_AUDIT_MODE:-full}"

out() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "$1" >> "$GITHUB_OUTPUT"
  fi
}

# Print at most <max> bytes of <file>: all of it, or its first <head> bytes and
# its last bytes with a marker between. Duplicated in notify-email.sh
# deliberately: the staged copies are runnable scripts, not a library.
head_tail() {
  local file="$1" max="$2" head="$3" size
  size="$(wc -c < "$file" | tr -d '[:space:]')"
  if [ "$size" -le "$max" ]; then
    cat "$file"
    return
  fi
  local tail=$((max - head - 64))
  head -c "$head" "$file"
  printf '\n\n[... %d bytes omitted ...]\n\n' "$((size - head - tail))"
  tail -c "$tail" "$file"
}

# The report as GitHub will show it: no image or HTML tag renders, and no HTML
# comment can pass for the kit's marker. GitHub fetches an image's URL for
# whoever views the draft, so an image could carry an unreleased finding to a
# host the agent chose. A zero-width space breaks `![` and each tag.
GAP="$(printf '\342\200\213')"
inert() {
  sed -e 's|<!--|\&lt;!--|g' -e "s|!\[|!${GAP}[|g" -e "s|<\([A-Za-z/!?]\)|<${GAP}\1|g" "$1"
}

# A code fence longer than any run of backticks in <file>, so nothing in it can
# close the fence and render as Markdown.
fence_for() {
  local longest
  longest="$({ grep -oE '`+' "$1" || true; } | awk '{ if (length($0) > n) n = length($0) } END { print n + 0 }')"
  [ "$longest" -ge 3 ] || longest=2
  printf '%*s' "$((longest + 1))" '' | tr ' ' '`'
}

# Create the draft from SUMMARY, MAX, COUNT, FORMAT_MISMATCH and BODY_FILE.
create_draft() {
  # Read the description from a file, not an argument: a 65 KB argument is
  # over some platforms' command-line limit.
  local description_file="${BODY_FILE}.description"
  (umask 077 && head -c 65000 "$BODY_FILE" > "$description_file")

  PAYLOAD="$(jq -n \
    --arg summary "$SUMMARY" \
    --rawfile description "$description_file" \
    --arg severity "$MAX" \
    --arg package "$PACKAGE" \
    '{
      summary: $summary,
      description: $description,
      severity: $severity,
      vulnerabilities: [
        {
          package: { ecosystem: "other", name: $package },
          vulnerable_version_range: "*",
          patched_versions: null,
          vulnerable_functions: []
        }
      ]
    }')"

  # The report exists only on this runner, so a transient failure must not
  # discard it. A retry after a create that succeeded but lost its response
  # files a duplicate draft; that is the cheaper failure.
  RESP=""
  for attempt in 1 2 3; do
    if RESP="$(gh api \
      --method POST \
      -H "Accept: application/vnd.github+json" \
      "/repos/${OWNER}/${REPO}/security-advisories" \
      --input - <<<"$PAYLOAD")"; then
      break
    fi
    if [ "$attempt" = 3 ]; then
      echo "Publish failed after 3 attempts. Fix the advisories token." >&2
      if [ "$RUN_STATUS" = "empty-report" ]; then
        echo "If notify_email is configured, the next step emails the session transcript;" >&2
        echo "otherwise it is lost." >&2
      else
        echo "If notify_email is configured, the next step emails the full report;" >&2
        echo "otherwise the report is lost and the audit must be re-run." >&2
      fi
      exit 1
    fi
    sleep $((attempt * 15))
  done

  GHSA="$(jq -r '.ghsa_id // empty' <<<"$RESP")"
  if [ -z "$GHSA" ]; then
    echo "Draft advisory created."
  else
    echo "Draft advisory created: ${GHSA} (details private to admins/security managers)."
  fi
  # Do NOT echo the advisory URL — public Actions logs would leak a private handle.
  out "advisory_url="
  out "ghsa_id=$GHSA"
  out "finding_count=$COUNT"
  out "max_severity=$MAX"
  out "format_mismatch=$FORMAT_MISMATCH"
  out "published=true"
}

if [ "$RUN_STATUS" = "empty-report" ]; then
  echo "Run status: empty report (filing a failed-run draft with the session transcript)."
  COUNT=0
  MAX="low"
  FORMAT_MISMATCH=false
  SUMMARY="[Security audit] ${DATE} — failed run: empty report"
  BODY_FILE="$(umask 077 && mktemp "${RUNNER_TEMP:-/tmp}/security-audit-advisory-body.XXXXXX")"
  trap 'rm -f "$BODY_FILE" "$BODY_FILE.description"' EXIT
  {
    echo "The audit agent finished without writing a report, so the job failed."
    echo "The session transcript below is the record of what it did."
    echo "Close this draft once you have read it."
    echo
    echo "## Run metadata"
    echo
    echo "- Mode: \`${MODE}\`"
    if [ -n "$RUN_URL" ]; then
      echo "- Actions run: ${RUN_URL}"
    fi
    echo "- Captured at (UTC): $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo
    echo "---"
    echo
    echo "## Agent session transcript"
    echo
    if [ -n "$SESSION" ] && [ -s "$SESSION" ]; then
      # Leave room under the 65535 advisory description cap. The clue to an
      # empty report (the report Write, a refusal, the final result) is at
      # the end of the transcript, so keep its start and its end.
      fence="$(fence_for "$SESSION")"
      echo "$fence"
      head_tail "$SESSION" 60000 8000
      echo
      echo "$fence"
    else
      echo "(no transcript was captured)"
    fi
    echo
  } > "$BODY_FILE"
  create_draft
  exit 0
fi

# Safe metadata only (no finding bodies) — the reusable drops stdout on every
# audit so no count or severity reaches the public log; a manual run still sees it.
echo "Report path: $REPORT"
echo "Report bytes: $(wc -c < "$REPORT" | tr -d '[:space:]')"
# The report is written by the agent and stdout may be read when run by hand,
# so no line of the report may reach stdout. Read one key at a time and emit its
# value only when the whole value matches a closed pattern. Read as bytes, so a
# space is ASCII whitespace alone, as cli/src/factory/security/audit.mjs reads it.
report_field() {
  LC_ALL=C sed -n "s/^- [*][*]$1:[*][*][[:space:]]*//p" "$REPORT" | tail -n 1 | LC_ALL=C sed 's/[[:space:]]*$//'
}

log_report_field() {
  local value
  value="$(report_field "$1")"
  if [ -z "$value" ]; then
    echo "$1: (absent)"
  elif printf '%s' "$value" | grep -qxiE "$2"; then
    echo "$1: $value"
  else
    echo "$1: (unrecognized)"
  fi
}

echo "Report metadata (validated):"
log_report_field "Mode" 'pr|full'
log_report_field "Date" '[0-9]{4}-[0-9]{2}-[0-9]{2}'
log_report_field "Max severity" 'none|medium|high|critical'
log_report_field "Finding count" '[0-9]{1,6}'
# Scope is free text by contract, so only its presence is reportable.
if grep -qE '^- [*][*]Scope:[*][*]' "$REPORT"; then
  echo "Scope: present (free text, not logged)"
else
  echo "Scope: (absent)"
fi

COUNT="$(LC_ALL=C grep -acE '^### F[0-9]+ (—|-)' "$REPORT" || true)"
COUNT="$(printf '%s' "$COUNT" | tr -d '[:space:]')"
if [ -z "$COUNT" ]; then COUNT=0; fi

echo "Parsed F-headings: $COUNT"

# The header count is agent-authored, so it is bounded before it reaches the log
# or the mismatch message. Its value is already reported by log_report_field
# above; only the mismatch verdict below needs it.
HEADER_COUNT="$(report_field "Finding count")"
HEADER_MALFORMED=false
if [ -n "$HEADER_COUNT" ] && ! printf '%s' "$HEADER_COUNT" | grep -qxE '[0-9]{1,6}'; then
  HEADER_MALFORMED=true
  HEADER_COUNT=""
fi

# One header line, wherever a second one sits (a code block included): with
# two, the header says two things and neither can be trusted.
HEADER_LINES="$(LC_ALL=C grep -acE '^- [*][*]Finding count:[*][*]' "$REPORT" || true)"
HEADER_LINES="$(printf '%s' "$HEADER_LINES" | tr -d '[:space:]')"
# A finding's field under no heading read as a finding: one was missed. The
# trusted verdict (.github/agent-runtime/security-fix.mjs) holds it too, and
# also takes a Unicode space as indent.
ASTRAY="$(LC_ALL=C awk '
  /^### F[0-9]+ (—|-)/ { inside = 1; next }
  /^###? / { inside = 0; next }
  !inside && /^[[:space:]]*[-*] [*][*](Severity|Introduced):[*][*]/ { astray = 1 }
  END { print astray ? "true" : "false" }
' "$REPORT")"

FORMAT_MISMATCH=false
MISMATCH_WHY=""
if [ "${HEADER_LINES:-0}" -gt 1 ]; then
  FORMAT_MISMATCH=true
  HEADER_COUNT=""
  MISMATCH_WHY="the header Finding count line appears more than once"
  echo "WARNING: header Finding count line appears more than once."
elif [ "$HEADER_MALFORMED" = "true" ]; then
  FORMAT_MISMATCH=true
  echo "WARNING: header Finding count is not a plain number."
elif [ "$COUNT" = "0" ] && [ -z "$HEADER_COUNT" ]; then
  FORMAT_MISMATCH=true
  MISMATCH_WHY="no header Finding count and no F-headings"
  echo "WARNING: no header Finding count and no '### Fn —' headings matched."
elif [ "$COUNT" = "0" ] && [ "$HEADER_COUNT" != "0" ]; then
  FORMAT_MISMATCH=true
  echo "WARNING: header Finding count=$HEADER_COUNT but no '### Fn —' headings matched."
# With no F-heading, a finding field in any form or case is a finding no heading
# carries. Matched as bytes, so no invalid UTF-8 around it can hide it.
elif [ "$COUNT" = "0" ] && LC_ALL=C grep -aqiE '[*][*](Severity|Introduced)([*][*]:|:[*][*])' "$REPORT"; then
  FORMAT_MISMATCH=true
  MISMATCH_WHY="a finding field with no F-heading"
  echo "WARNING: a finding field with no '### Fn —' heading."
elif [ "$ASTRAY" = "true" ]; then
  FORMAT_MISMATCH=true
  MISMATCH_WHY="a finding field is under no F-heading"
  echo "WARNING: a finding field is under no '### Fn —' heading."
fi
if [ "$FORMAT_MISMATCH" = "true" ] && [ -z "$MISMATCH_WHY" ]; then
  MISMATCH_WHY="header Finding count=${HEADER_COUNT:-unparseable} but F-headings=${COUNT}"
fi

MAX="low"
if [ "$COUNT" != "0" ]; then
  MAX="medium"
  if grep -qiE '\*\*Severity:\*\*[[:space:]]*Critical' "$REPORT"; then
    MAX="critical"
  elif grep -qiE '\*\*Severity:\*\*[[:space:]]*High' "$REPORT"; then
    MAX="high"
  fi
fi

if [ "$COUNT" = "0" ]; then
  SUMMARY="[Security audit] ${DATE} — clean run (0 Medium+ findings)"
else
  SUMMARY="[Security audit] ${DATE} — ${COUNT} finding(s), max=${MAX}"
fi
if [ "$FORMAT_MISMATCH" = "true" ]; then
  SUMMARY="[Security audit] ${DATE} — FORMAT MISMATCH (header=${HEADER_COUNT:-unparseable}, headings=${COUNT})"
fi
SUMMARY="$(printf '%s' "$SUMMARY" | head -c 1024)"

# The body holds every finding and the session transcript: write it to a
# private, unpredictable file and remove it on exit.
BODY_FILE="$(umask 077 && mktemp "${RUNNER_TEMP:-/tmp}/security-audit-advisory-body.XXXXXX")"
trap 'rm -f "$BODY_FILE" "$BODY_FILE.description"' EXIT

# On a `fixed` verdict, SECURITY_AUDIT_FIX_HEAD is the audited head, and the
# draft opens with the marker the step that pushes the patch finds it by
# (docs/security-audit.md, ADR 0055). It is the first line, which the agent's
# report cannot be. Nothing is marked fixed here: nothing has been pushed.
fix_marker() {
  if printf '%s' "${SECURITY_AUDIT_FIX_HEAD:-}" | grep -qxE '[0-9a-f]{40}'; then
    echo "<!-- agent-kit:security-fix-pending head=${SECURITY_AUDIT_FIX_HEAD} -->"
  fi
}

{
  fix_marker
  inert "$REPORT"
  echo
  echo "---"
  echo
  echo "## Run metadata"
  echo
  echo "- Mode: \`${MODE}\`"
  if [ -n "$RUN_URL" ]; then
    echo "- Actions run: ${RUN_URL}"
  fi
  echo "- Captured at (UTC): $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if [ "$FORMAT_MISMATCH" = "true" ]; then
    echo "- Format mismatch: ${MISMATCH_WHY}"
  fi

  if [ -n "$SESSION" ] && [ -f "$SESSION" ] && [ -s "$SESSION" ]; then
    echo
    echo "---"
    echo
    echo "## Agent session transcript"
    echo
    # Leave room under the 65535 advisory description cap.
    fence="$(fence_for "$SESSION")"
    echo "$fence"
    head -c 40000 "$SESSION"
    echo
    echo "$fence"
  elif [ -n "$CLI_LOG" ] && [ -f "$CLI_LOG" ] && [ -s "$CLI_LOG" ]; then
    echo
    echo "---"
    echo
    echo "## Agent CLI log (truncated)"
    echo
    fence="$(fence_for "$CLI_LOG")"
    echo "$fence"
    head -c 35000 "$CLI_LOG"
    echo
    echo "$fence"
  fi
} > "$BODY_FILE"

create_draft
