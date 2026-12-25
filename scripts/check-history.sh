#!/usr/bin/env bash
# 📌 Full-history scan for secrets and personal infrastructure details.
# Complements scripts/check-public.ts (working tree) and GitHub secret
# scanning (enable at publish time; see docs/publishing.md). Patterns
# are assembled from fragments so this script does not match itself.
# Reports pattern categories only via grep context of the match line's
# commit; review matches manually before publishing.
set -u
cd "$(dirname "$0")/.." || exit 2

patterns=(
  "BEGIN [A-Z ]*PRIVATE"" KEY"
  "ghp_[A-Za-z0-9]{20,}"
  "github_pat_[A-Za-z0-9_]{20,}"
  "AKIA[0-9A-Z]{16}"
  "xox[baprs]-[A-Za-z0-9-]{10,}"
  "eyJ[A-Za-z0-9_-]{10,}"'\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}'
  "100"'\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+'
  "(^|[^A-Za-z])ya""nagi([^A-Za-z]|$)"
  "(^|[^A-Za-z])mina""se([^A-Za-z]|$)"
  "Cono""Ha"
  "Bearer [A-Za-z0-9._-]{24,}"
)

status=0
if ! history_patch="$(git log --all -p -U0 --format='commit %H' -- . \
  ':!bun.lock' ':!scripts/check-history.sh' ':!scripts/check-public.ts')"; then
  echo "check-history: git log failed; refusing to pass" >&2
  exit 2
fi
if [ -z "$history_patch" ]; then
  echo "check-history: empty history; refusing to pass" >&2
  exit 2
fi
for pat in "${patterns[@]}"; do
  if printf '%s\n' "$history_patch" | grep -qE "$pat"; then
    echo "check-history: matched pattern category: $pat" >&2
    status=1
  fi
done

# 📌 Forbidden key material anywhere in history (added, modified, deleted).
history_names="$(git log --all --name-only --format= -- .)" || {
  echo "check-history: git log failed; refusing to pass" >&2
  exit 2
}
if printf '%s\n' "$history_names" | grep -qiE '\.(keystore|jks|p12|pem|key)$'; then
  echo "check-history: key material file present in history" >&2
  status=1
fi
# 📌 運用者専用ファイル（.env実体・署名設定・実時刻表）が履歴に無いこと
if printf '%s\n' "$history_names" | grep -vE '(^|/)\.env\.example$' \
  | grep -qE '(^|/)\.env($|\.)|(^|/)keystore\.properties$|timetable\.local\.json$'; then
  echo "check-history: operator-only file present in history" >&2
  status=1
fi

if [ "$status" -eq 0 ]; then
  echo "check-history ok"
fi
exit "$status"
