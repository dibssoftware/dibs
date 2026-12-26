#!/bin/sh
# The whole suite on your own Macs, before a release: GitHub's workflows run it on Linux and Windows only.
#
#   sh test/macs.sh here macbook macbook     # split three ways: one part on this Mac, two on that one
#
# Each part is a dibs job, so it takes its turn. A machine is a name from dibs machines. Exits 0 only when every
# part passed, and says which commit that was: release that one.
set -u
[ $# -gt 0 ] || { echo 'which Macs? sh test/macs.sh here [machine ...]' >&2; exit 2; }
cd "$(dirname "$0")/.." || exit 2
[ -z "$(git status --porcelain)" ] || { echo 'commit first: what passes here has to be what ships' >&2; exit 2; }
commit=$(git rev-parse HEAD) parts=$# logs=$(mktemp -d) i=0 bad=0 pids=
for on in "$@"; do
  files=$(ls test/*.test.mjs | awk "NR % $parts == $i")
  [ "$on" = here ] && set -- || set -- --on "$on"
  # shellcheck disable=SC2086
  "${DIBS:-dibs}" run test "$@" --time-limit 30m ${MACS_PRIORITY:+-p "$MACS_PRIORITY"} -m "dibs's own tests before a release, part $((i + 1)) of $parts" \
    -- node --test --test-concurrency=4 --test-timeout=180000 $files > "$logs/$i-$on.log" 2>&1 &
  pids="$pids $!:$i-$on"
  i=$((i + 1))
done
for x in $pids; do
  f="$logs/${x#*:}.log"
  wait "${x%%:*}"; code=$?
  # Exit 0 alone isn't enough: the count has to be there, and say none failed.
  if [ $code = 0 ] && grep -q '^ℹ fail 0' "$f"; then echo "passed  ${x#*:}  $(grep '^ℹ pass' "$f")"
  else bad=1; echo "FAILED  ${x#*:}  exit $code  $f"; sed -n '/failing tests/,$p' "$f" | grep '^✖' | sort -u; fi
done
[ $bad = 0 ] && echo "all of it passed on $commit" || { echo "not passed: $commit"; exit 1; }
