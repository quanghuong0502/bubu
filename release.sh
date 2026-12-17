#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

V="${1:-}"
if [[ ! "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: ./release.sh X.Y.Z" >&2
  exit 1
fi

TOTAL=5
BRANCH=$(git rev-parse --abbrev-ref HEAD)
step() { printf '\n[%d/%d] %s\n' "$1" "$TOTAL" "$2"; }
bar() { local n=$1 i; printf '['; for ((i=0;i<TOTAL;i++)); do ((i<n)) && printf '#' || printf '-'; done; printf '] %d%%\n' $((n*100/TOTAL)); }

if git rev-parse "v$V" >/dev/null 2>&1; then echo "Tag v$V already exists." >&2; exit 1; fi
if [[ ! -s app-desktop/RELEASE_NOTES.md ]]; then echo "app-desktop/RELEASE_NOTES.md is empty." >&2; exit 1; fi

step 1 "Bump version to $V"
./ver.sh "$V"
bar 1

step 2 "Commit changes"
git add -A
git commit -m "Release $V"
bar 2

step 3 "Create tag v$V"
git tag "v$V"
bar 3

step 4 "Push branch $BRANCH"
git push origin "$BRANCH"
bar 4

step 5 "Push tag v$V"
git push origin "v$V"
bar 5

printf '\nDone. Track the build in the GitHub Actions tab.\n'