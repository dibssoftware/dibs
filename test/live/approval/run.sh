#!/bin/bash
# What a person sees when Claude Code asks to approve a dibs run, for real: the installed Claude
# Code, in a throwaway home with this checkout's guard hook, against a scripted model on this
# machine (no paid call). It checks that:
#   1. the guard turns a bare xcodebuild down, and the resent dibs run still needs approval;
#   2. the words in the tool call's description are what the approval box shows;
#   3. "don't ask again" saves Bash(dibs run *), which lets a different wrapped command through,
#      and plain "Yes" saves nothing and asks again (docs/approvals.md says so).
# The commands it approves make an empty file and a folder in its own temp folder. It never reads
# or writes your settings. Not in the suite: it needs Claude Code installed.
#
#   bash test/live/approval/run.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd -P); ROOT=$(cd "$HERE/../../.." && pwd -P)
CLAUDE=${CLAUDE_BIN:-$(readlink -f "$HOME/.local/bin/claude")}
TMP=$(mktemp -d "${TMPDIR:-/tmp}/dibs-approval.XXXXXX"); TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT
fail=0; ok() { echo "ok - $1"; }; bad() { echo "NOT OK - $1"; fail=1; }

go() { # name, port, key to press, steps
  local h="$TMP/$1"; mkdir -p "$h/work" "$h/cfg" "$h/dibs"; printf '%s' "$4" > "$h/steps.json"; : > "$h/log.txt"
  python3 - "$h" <<'P'
import json,sys
h=sys.argv[1]; k='sk-ant-local-test-000000000000000000'[-20:]
json.dump({'hasCompletedOnboarding':True,'theme':'dark','customApiKeyResponses':{'approved':[k],'rejected':[]},'projects':{h+'/work':{'hasTrustDialogAccepted':True,'hasCompletedProjectOnboarding':True}}},open(h+'/cfg/.claude.json','w'))
P
  echo '{}' > "$h/cfg/settings.json"
  DIBS_HOME="$h/dibs" DIBS_NO_SESSION=1 node "$ROOT/bin/dibs.mjs" guard install --settings "$h/cfg/settings.json" >/dev/null
  node "$HERE/model.mjs" "$h/steps.json" "$h/log.txt" "$2" & local m=$!
  sleep 1; PRESS_KEY=$3 python3 "$HERE/drive.py" "$CLAUDE" "$2" "$h"; kill $m; wait $m 2>/dev/null
}
RUN='dibs run xcode-build -m \"check the new settings screen compiles\" -- xcodebuild -scheme App build'
MAKE='[{"command":"dibs run notes -m \"make the first test file\" -- touch first.txt","description":"Make the first test file"},{"command":"dibs run notes -m \"make a test folder\" -- mkdir second-folder","description":"Make a test folder"},{"text":"finished"}]'
go guard 18941 4 "[{\"command\":\"xcodebuild -scheme App build\",\"description\":\"Build the app\"},{\"command\":\"$RUN\",\"description\":\"Check the new settings screen compiles\"},{\"text\":\"finished\"}]" &
go always 18942 2 "$MAKE" &
go once 18943 1 "$MAKE" &
wait
grep -q "Put the same words in the tool call's description" "$TMP/guard/log.txt" && ok 'the guard says why, and asks for plain words in the description' || bad 'the guard line'
python3 - "$TMP/guard/prompts.json" <<'P' && ok 'the resent command still needs approval, and the box leads with the plain words' || bad 'the approval box'
import json,sys
p=json.load(open(sys.argv[1])); box=p[0].split('Bash command')[1]
sys.exit(not (box.strip().startswith('Check the new settings screen compiles') and '1. Yes' in box))
P
asked() { python3 -c "import json,sys; print(len(json.load(open(sys.argv[1]))))" "$TMP/$1/prompts.json"; }
[ "$(asked once)" = 2 ] && [ ! -e "$TMP/once/work/second-folder" ] && [ ! -e "$TMP/once/work/.claude/settings.local.json" ] && ok 'plain Yes saves nothing and asks again' || bad 'plain Yes'
grep -q '"Bash(dibs run \*)"' "$TMP/always/work/.claude/settings.local.json" && ok "don't ask again saves Bash(dibs run *)" || bad 'what it saves'
[ "$(asked always)" = 1 ] && [ -d "$TMP/always/work/second-folder" ] && ok 'with it saved, a different wrapped command runs without asking' || bad 'the second command'
exit $fail
