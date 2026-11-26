#!/bin/sh
# Stands between an agent tool and the dibs hook in test/live/vendors/run.mjs: saves the
# hook's raw stdin, its environment and its answer under $1, then runs the hook command
# ($2, as dibs guard install --for wrote it) exactly as the tool would have.
dir=$1; shift
mkdir -p "$dir"
n=$(date +%s%N 2>/dev/null || date +%s)-$$
cat > "$dir/$n.in.json"
env | sort > "$dir/$n.env"
sh -c "$1" < "$dir/$n.in.json" > "$dir/$n.out.json" 2> "$dir/$n.err"
code=$?
echo "$code" > "$dir/$n.code"
cat "$dir/$n.out.json"
cat "$dir/$n.err" >&2
exit $code
