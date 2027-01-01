// No new simulators: a job that makes or erases one is turned away, with how to borrow one of the few dibs keeps.
// On 2026-12-30 agents made 255 on the MacBook, 211 of them from test scripts that made one, used it and deleted it.
// Each sets up its own copy of iOS at its first start, about 8 GB written to the SSD: 2 TB that day.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, resCfg, loadConfig } from './config.mjs';
import { OS } from './platform.mjs';

const MAKES = new Set(['create', 'clone', 'erase']);
export const maxOf = cfg => { const p = resCfg(cfg, 'sim-own').pool; return p ? p.max ?? 3 : 0; };
export const why = (sub, max) => `simctl ${sub} is turned away: a new or erased simulator sets up iOS again, and that writes about 8 GB to the SSD. `
  + `This Mac keeps ${max} and opens them again. Borrow one: dibs run sim-own -m "..." -- <command>, and use $SIM. `
  + 'Add --ios 26.5 or --device "iPhone 17 Pro" for another kind, --fresh for one without the last job\'s apps. Which there are: dibs sims';

// The simctl subcommand that makes or erases a simulator when this command line runs, or null. Inside a dibs run too,
// and in $(...) and sh -c '...', which is how an agent keeps the new one's udid. Text that only mentions one is left
// alone: on 2027-01-01 the first agent this stopped was writing a note about it, in a heredoc.
const STARTS = /(^|\/)(xcrun|simctl|dibs|sudo|env|time|command|nohup|exec|if|while|then|do|else|!)$/;
export function makes(cmd, split, deep = 0) {
  if (deep > 3) return null;
  for (const seg of split(cmd) || []) {
    for (const inner of seg.flatMap(w => w.runs || [])) { const sub = makes(inner, split, deep + 1); if (sub) return sub; }
    const words = seg.filter(x => !x.redir).map(x => x.text), from = words.findIndex(x => !/^[A-Za-z_]\w*=/.test(x));
    if (from < 0) continue;
    const w = words.slice(from);
    const c = w.findIndex((x, k) => /(^|\/)(sh|bash|zsh)$/.test(x) && /^-\w*c$/.test(w[k + 1] || '')), sh = c >= 0 && w[c + 2] && makes(w[c + 2], split, deep + 1);
    if (sh) return sh;
    const i = w.findIndex(x => /(^|\/)simctl$/.test(x));
    if (i < 0 || !STARTS.test(w[0])) continue;
    const sub = w[w[i + 1] === '--set' ? i + 3 : i + 1];
    if (MAKES.has(sub)) return sub;
  }
  return null;
}
export function gate(input, split, cfg = loadConfig()) {
  const max = maxOf(cfg), sub = max ? makes(input.tool_input.command, split) : null;
  return sub && { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `dibs guard: ${why(sub, max)}` } };
}

// Scripts never pass the hook. A job dibs runs finds this xcrun first: everything goes on, except making and erasing
// simulators. dibs itself asks Apple's by its full path (src/simctl.mjs).
const DIR = path.join(HOME, 'bin');
const REAL = process.env.DIBS_XCRUN || '/usr/bin/xcrun';
export function shim(env, cfg = loadConfig()) {
  const max = OS === 'macos' || process.env.DIBS_XCRUN ? maxOf(cfg) : 0;
  if (!max) return env;
  const q = s => `'${s.replace(/'/g, `'\\''`)}'`;
  const text = `#!/bin/sh
# Written by dibs: no new simulators (pool.max of sim-own in ~/.dibs/config.json, 0 for no limit).
sim= skip=
for a; do
  if [ -n "$skip" ]; then skip=; continue; fi
  if [ -z "$sim" ]; then [ "$a" = simctl ] && sim=1; continue; fi
  case "$a" in
    --set) skip=1 ;;
    create|clone|erase) printf 'dibs: %s\\n' ${q(why('ARG', max))} | sed "s/ARG/$a/" >&2; exit 78 ;;
    *) break ;;
  esac
done
# On to the next xcrun on the PATH, which may be a wrapper of the person's own. Should that one come back here, straight to Apple's.
if [ -z "$DIBS_XCRUN_ONCE" ]; then
  export DIBS_XCRUN_ONCE=1
  IFS=:
  for d in $PATH; do [ "$d" != ${q(DIR)} ] && [ -x "$d/xcrun" ] && exec "$d/xcrun" "$@"; done
fi
exec ${q(REAL)} "$@"
`;
  const file = path.join(DIR, 'xcrun');
  try {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) {
      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(`${file}.${process.pid}`, text, { mode: 0o755 });
      fs.renameSync(`${file}.${process.pid}`, file);
    }
    env.PATH = [DIR, ...String(env.PATH || '').split(':').filter(p => p !== DIR)].join(':');
  } catch {}   // a full disk: the job runs as it always did
  return env;
}
