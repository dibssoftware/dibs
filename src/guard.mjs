// dibs guard: a Claude Code PreToolUse hook that catches heavy Bash commands
// run outside dibs, and either wraps them in `dibs run` or sends the agent back
// with the exact command to use. It reads the shell command, never runs it, and
// takes no lock. Anything it can't read, or any error, lets the command through
// unchanged: blocking legit work is worse than missing a build. It also turns
// away edits to paths another session holds a file lease on (src/files.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpGuard, fileGuard, resList, sharedNudge } from './files.mjs';
import { KILL_HINT } from './util.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_BIN = path.join(ROOT, 'bin', 'dibs-guard.mjs');
// Claude Code runs hooks and Bash commands through Git Bash on Windows, where a
// .mjs doesn't run by name: there node runs it, from a path written with /.
const WIN = process.platform === 'win32';
const viaNode = file => (WIN ? `node ${quote(file.replace(/\\/g, '/'))}` : quote(file));
// The same folder as config.mjs's HOME, worked out here because the hook loads no other module.
const DIBS_HOME = process.env.DIBS_HOME || path.join(os.homedir(), '.dibs');
const CONFIG = path.join(DIBS_HOME, 'config.json');
const STATE = path.join(DIBS_HOME, 'state.json');
const LOG = path.join(DIBS_HOME, 'guard.log');
// Who has a message from the person waiting: { session_id: [agent ids] }, or
// no file at all. src/talk.mjs keeps it; the hook only reads it.
const INBOX = path.join(DIBS_HOME, 'inbox.json');
// dibs listen's list of who listens (src/talk.mjs), and the sessions kept going at a stop to start one.
const LISTENERS = path.join(DIBS_HOME, 'listeners.json');
const REARMED = path.join(DIBS_HOME, 'rearm.json');
// Sessions remembered in REARMED: enough for every session a machine runs in a day or two.
const REMIND_KEEP = 200;
// Stops in a row a session is kept going with no listener starting in between. A listen that
// can't start (dibs broken, no background tasks here) would otherwise wake the agent, fail, and
// keep it going again at every stop, for ever; after this many it's left alone until one starts.
const REARM_MAX = 3;
// A Bash background task running dibs listen, however dibs was named: dibs, ~/bin/dibs, dibs.mjs.
const LISTEN_CMD = /(^|[\s;&|(/'"])dibs(\.mjs)?['"]?\s+listen\b/;
// The threads themselves, which the hook only searches for a subagent's id.
const MESSAGES = path.join(DIBS_HOME, 'messages.json');
// Fingerprints of stored secrets (src/prints.mjs). Absent when none is stored, and then the hook loads nothing more.
const PRINTS = path.join(DIBS_HOME, 'prints.json');
// Who has heard the rest of the rules (src/primer.mjs firstUse): read on a dibs call, and
// primer.mjs loaded only when this session and agent isn't in it yet.
const FIRST_USE = path.join(DIBS_HOME, 'firstuse.json');
const T3_THREADS = path.join(DIBS_HOME, 't3threads.json');
// A Bash command that calls dibs, however it was named: dibs, ~/bin/dibs, dibs.mjs.
const DIBS_CALL = /(^|[\s;&|(/'"])dibs(\.mjs)?['"]?(\s|$)/;
const SETTINGS = process.env.DIBS_CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');

// What counts as heavy: the command's first words, once env, npx, time, cd and
// friends are peeled off, and the resource it needs. A word may use * and the
// first is matched by its basename; $ means "and nothing after". Any argument in
// `unless` makes it a quick read, as does `reads` returning true for the
// arguments; `with` needs one of its arguments present.
// Add or switch these off in ~/.dibs/config.json under guard.rules.
// A command aimed at a pool simulator ($SIM, a dibs-pool-N name, or the udid of
// one) belongs to sim-own. Queueing it for the shared sim would wait on a
// device it never touches.
const POOL_REF = /\$\{?SIM(_NAME)?\b|\bdibs-pool-\d+/;
let udids = null;
function poolUdids() {
  try { udids ??= (JSON.parse(fs.readFileSync(STATE, 'utf8')).pool || []).map(d => d.udid).filter(Boolean); } catch { udids = []; }
  return udids;
}
const ownSim = argv => argv.some(a => POOL_REF.test(a) || poolUdids().some(u => a.includes(u)));
const sim = argv => (ownSim(argv) ? 'sim-own' : 'sim');
// simctl subcommands that need no simulator turn: reads, and managing devices
// that aren't running (create, delete, erase, which refuses a booted one, and
// runtimes). Queueing those behind the shared sim and its disk floor would stop
// an agent deleting simulators to free disk until disk is free. Some read or
// write by their arguments: `ui <device> appearance` reads, with a value it sets.
const SIMCTL_READS = new Set(['list', 'help', '--help', '-h', '--version', 'getenv', 'get_app_container', 'listapps', 'appinfo', 'pbpaste',
  'create', 'delete', 'erase', 'runtime']);
function simctlRead(rest) {
  const i = rest[0] === '--set' ? 2 : 0;   // --set <path> picks a device set and comes first
  const [sub, a, b, c] = rest.slice(i);
  if (SIMCTL_READS.has(sub)) return true;
  if (sub === 'ui') return c == null;
  if (sub === 'status_bar') return b === 'list';
  if (sub === 'io') return b === 'enumerate';
  if (sub === 'bootstatus') return !rest.includes('-b');   // -b boots it first
  return false;
}
// A simulator named by its udid alone (-destination id=<udid>) is a simulator
// too. Real devices' ids aren't shaped 8-4-4-4-12.
const SIM_ID = /(^|,)id=[0-9A-F]{8}-([0-9A-F]{4}-){3}[0-9A-F]{12}\b/i;
const simTest = argv => argv.some(a => a === 'test' || a === 'test-without-building') && (ownSim(argv) || argv.some(a => /Simulator/.test(a) || SIM_ID.test(a)));
const RULES = {
  xcodebuild: { match: 'xcodebuild', res: argv => (simTest(argv) ? `${sim(argv)},xcode-build` : 'xcode-build'),
    unless: ['-version', '-showsdks', '-list', '-showBuildSettings', '-showdestinations', '-showTestPlans', '-help', '-usage',
      '-license', '-checkFirstLaunchStatus', '-runFirstLaunch', '-find-executable', '-find-library', '-showComponent'] },
  simctl: { match: 'simctl', res: sim, reads: simctlRead },
  'swift-test': { match: 'swift test', res: 'test', unless: ['--help', '-h', '--list-tests'] },
  playwright: { match: ['playwright test', 'pnpm playwright test', 'yarn playwright test'], res: 'playwright', unless: ['--help', '-h', '--list'] },
  vitest: { match: ['vitest', 'pnpm vitest', 'yarn vitest'], res: 'test', unless: ['--version', '-v', '--help', '-h', 'list', 'init'] },
  jest: { match: ['jest', 'pnpm jest', 'yarn jest'], res: 'test', unless: ['--version', '-v', '--help', '-h', '--listTests', '--showConfig'] },
  'npm-test': { match: ['npm test', 'npm t', 'npm run test*', 'npm run-script test*', 'pnpm test', 'pnpm t', 'pnpm run test*',
    'yarn test', 'yarn run test*', 'bun test', 'bun run test*'], res: 'test' },
  // --test-only and --test-name-pattern run a file's tests without --test too.
  'node-test': { match: 'node', with: ['--test', '--test-*'], res: 'test' },
  // A type check of a big app takes 1.5 GB: on 2026-10-22 six at once, outside
  // dibs, put 9 GB into swap and took free disk to 1.4 GB. Not --watch, which
  // never ends, and not the quick ones.
  tsc: { match: ['tsc', 'vue-tsc', 'npm run typecheck*', 'npm run type-check*', 'pnpm typecheck*', 'pnpm run typecheck*', 'pnpm type-check*',
    'yarn typecheck*', 'yarn run typecheck*', 'bun run typecheck*'], res: 'test',
    unless: ['--version', '-v', '--help', '-h', '--init', '--showConfig', '--watch', '-w', '--listFiles', '--listFilesOnly', '--all'] },
  wrangler: { match: ['wrangler deploy', 'wrangler publish', 'wrangler pages deploy', 'wrangler versions deploy'], res: 'deploy', unless: ['--help', '-h', '--dry-run'] },
  vercel: { match: ['vercel deploy', 'vercel --prod', 'vercel --yes', 'vercel -y', 'vercel $'], res: 'deploy', unless: ['--version', '-v', '--help', '-h'] },
  'deploy-script': { match: ['ship*.sh', 'deploy*.sh', 'npm run deploy*', 'pnpm run deploy*', 'yarn deploy', 'yarn run deploy*', 'bun run deploy*'], res: 'deploy' },
};

// Words that come before the command and stay before dibs.
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'time', 'command', 'exec']);
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
// DIBS_GUARD=off in front of a command, as a real assignment: in a quoted
// message or a file name it's only words.
const OFF = /^DIBS_GUARD=(0|off|false|no)$/;

// Commands that run another command: dibs goes in front of them, and the
// command they run is what gets matched. Each returns the index of that
// command, or null when the word isn't acting as a wrapper here.
const flags = (words, j, takesValue = []) => {
  while (words[j]?.startsWith('-')) j += takesValue.includes(words[j]) ? 2 : 1;
  return j;
};
const runner = (words, i) => { const j = flags(words, i + 1, ['-p', '--package']); return words[j] === '--' ? j + 1 : j; };
const PREFIX = {
  env: (w, i) => { let j = flags(w, i + 1, ['-u', '--unset', '-C', '--chdir']); while (ASSIGN.test(w[j] || '')) j++; return j; },
  nice: (w, i) => flags(w, i + 1, ['-n']),
  caffeinate: (w, i) => flags(w, i + 1, ['-t', '-w']),
  taskpolicy: (w, i) => flags(w, i + 1, ['-c', '-d', '-g', '-t', '-l', '-m', '-p']),
  xargs: (w, i) => flags(w, i + 1, ['-n', '-P', '-I', '-L', '-s', '-E', '-J', '-R', '-S', '-a', '-d']),
  timeout: (w, i) => flags(w, i + 1, ['-s', '-k', '--signal', '--kill-after']) + 1,
  gtimeout: (w, i) => PREFIX.timeout(w, i),
  nohup: (w, i) => i + 1,
  time: (w, i) => flags(w, i + 1, ['-o']),   // /usr/bin/time; the shell's own time is a keyword
  sudo: (w, i) => flags(w, i + 1, ['-u', '-g', '-C', '-D', '-h', '-p', '-U', '-r', '-t', '-T']),
  xcrun: (w, i) => {
    let j = i + 1;
    while (['-sdk', '--sdk', '-toolchain', '--toolchain'].includes(w[j])) j += 2;   // not --find: xcrun --find xcodebuild is a lookup
    return ['xcodebuild', 'simctl'].includes(w[j]) ? j : null;
  },
  npx: runner,
  bunx: runner,
  bun: (w, i) => (w[i + 1] === 'x' ? runner(w, i + 1) : null),
  npm: (w, i) => (w[i + 1] === 'exec' ? runner(w, i + 1) : null),
  pnpm: (w, i) => (['exec', 'dlx'].includes(w[i + 1]) ? runner(w, i + 1) : null),
  yarn: (w, i) => (['exec', 'dlx'].includes(w[i + 1]) ? runner(w, i + 1) : null),
  // bash -x deploy.sh runs the script; -c and -s run text we can't see as a command.
  bash: (w, i) => {
    const j = flags(w, i + 1, ['-o', '+o', '-O', '+O']);
    return w[j] && !w.slice(i + 1, j).some(f => /^-[a-zA-Z]*[cs]/.test(f)) ? j : null;
  },
  sh: (w, i) => PREFIX.bash(w, i),
  zsh: (w, i) => PREFIX.bash(w, i),
};
// Package managers' own flags before the script name (npm --prefix web test).
const PM = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const PM_VALUE = ['--prefix', '-C', '--cwd', '--dir', '--filter', '-F', '-w', '--workspace'];

const base = s => s.slice(s.lastIndexOf('/') + 1);

// The shell command split into simple commands, each a list of words with
// where they start. Quotes are removed; $(...), backticks and $VARS mark a word
// opaque; redirect targets are marked; heredoc bodies are skipped. Each list
// also says how many ( ) subshells it's in (depth), so a cd inside one ends
// with it, and whether its input is piped from the one before (pipe). Null when
// it can't be read (an open quote, an unterminated heredoc).
export function split(src) {
  const segs = [], docs = [];
  let seg = [], w = null, redir = false, depth = 0, pipe = false;
  const word = i => (w ||= { text: '', start: i, quoted: false, opaque: false });
  // What a $(...) or a pair of backticks in the word runs. One in single quotes, escaped or in a heredoc is only text.
  const ran = (a, b) => { (w.runs ||= []).push(src.slice(a + (src[a] === '`' ? 1 : 2), b)); };
  const end = () => {
    if (!w) return;
    // A group's brace ends the simple command before it. The word is dropped
    // before cutting: cut() ends the current word first, and ending this one
    // again called cut() again, without end (every { ...; } overflowed the stack
    // until 0.0.178, and the hook let those commands through unguarded).
    if (!w.quoted && (w.text === '{' || w.text === '}')) { w = null; cut(); return; }
    w.redir = redir; redir = false;
    seg.push(w); w = null;
  };
  const cut = () => { w && end(); if (seg.length) { segs.push(Object.assign(seg, { depth, pipe })); pipe = false; } seg = []; w = null; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i], d = src[i + 1];
    if (c === ' ' || c === '\t') end();
    else if (c === '\n') {
      cut();
      if (docs.length) { i = bodies(src, i + 1, docs) - 1; if (i < 0) return null; docs.length = 0; }
    }
    else if (c === '#' && !w) { while (i + 1 < src.length && src[i + 1] !== '\n') i++; }
    else if (c === '\\') { if (d !== '\n') { word(i).text += d ?? ''; w.quoted = true; } i++; }
    else if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0) return null;
      word(i).text += src.slice(i + 1, j); w.quoted = true; i = j;
    }
    else if (c === '"') {
      word(i).quoted = true;
      let j = i + 1;
      for (; src[j] !== '"'; j++) {
        if (j >= src.length) return null;
        if (src[j] === '\\') w.text += src[++j];
        else if (src[j] === '`' || (src[j] === '$' && src[j + 1] === '(')) {
          const k = src[j] === '`' ? src.indexOf('`', j + 1) : closing(src, j + 1);
          if (k < 0) return null;
          w.opaque = true; w.text += src.slice(j, k + 1); ran(j, k); j = k;
        }
        else { if (src[j] === '$') w.opaque = true; w.text += src[j]; }
      }
      i = j;
    }
    else if (c === '`' || (c === '$' && d === '(') || ((c === '<' || c === '>') && d === '(')) {
      const k = c === '`' ? src.indexOf('`', i + 1) : closing(src, i + 1);
      if (k < 0) return null;
      word(i).opaque = true; w.text += src.slice(i, k + 1); ran(i, k); i = k;
    }
    else if (c === '$') { word(i).opaque = true; w.text += c; }
    else if (c === '(' || c === ')' || c === ';') { cut(); depth = Math.max(0, depth + (c === '(') - (c === ')')); }
    else if (c === '|') { cut(); if (d === '|') i++; else { pipe = true; if (d === '&') i++; } }
    else if (c === '&' && d !== '>') { cut(); if (d === '&') i++; }
    else if (c === '<' || c === '>' || c === '&') {
      if (w && /^\d+$/.test(w.text) && !w.quoted) w = null;   // the fd in 2>&1
      else end();
      if (c === '<' && d === '<' && src[i + 2] !== '<') {
        i += 2;
        const dash = src[i] === '-';
        if (dash) i++;
        while (src[i] === ' ' || src[i] === '\t') i++;
        let delim = '';
        for (; i < src.length && !/[\s;&|<>()]/.test(src[i]); i++) if (!`'"\\`.includes(src[i])) delim += src[i];
        i--;
        docs.push({ delim, dash });
        continue;
      }
      while ('<>&|'.includes(src[i + 1]) && src[i + 1] !== undefined) i++;
      redir = true;
    }
    else word(i).text += c;
  }
  if (docs.length) return null;
  cut();
  return segs;
}

// Index of the ")" closing the "(" at i, or -1.
export function closing(src, i) {
  for (let depth = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') i++;
    else if (c === "'") { i = src.indexOf("'", i + 1); if (i < 0) return -1; }
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

// Where the line after the last heredoc body starts, or -1 if one never ends.
function bodies(src, pos, docs) {
  for (const doc of docs) {
    for (;;) {
      if (pos > src.length) return -1;
      let nl = src.indexOf('\n', pos);
      if (nl < 0) nl = src.length;
      const line = src.slice(pos, nl);
      pos = nl + 1;
      if ((doc.dash ? line.replace(/^\t+/, '') : line) === doc.delim) break;
    }
  }
  return pos;
}

// One simple command: where dibs would go, and the words of what it runs.
// Null when it starts with something opaque or a form we don't follow.
function peel(seg) {
  const words = seg.filter(w => !w.redir);
  const t = words.map(w => w.text);
  let i = 0, at = null;
  for (;;) {
    const w = words[i];
    if (!w || w.opaque || (OFF.test(w.text) && at === null)) return null;
    if (!w.quoted && KEYWORDS.has(w.text) && at === null) {
      i++;
      if (w.text === 'time') i = flags(t, i);
      if (w.text === 'command' && t[i]?.startsWith('-')) return null;   // command -v is a lookup
      continue;
    }
    if (ASSIGN.test(w.text) && at === null) { i++; continue; }
    at ??= w.start;
    const next = PREFIX[w.quoted ? '' : base(w.text)]?.(t, i);
    if (next == null) break;
    // env DIBS_GUARD=off xcodebuild switches it off too
    if (t.slice(i, next).some(a => OFF.test(a))) return null;
    i = next;
  }
  let argv = t.slice(i);
  if (PM.has(base(argv[0]))) {
    argv = [argv[0], ...argv.slice(flags(argv, 1, PM_VALUE))];
    if (argv[1] === 'workspace') argv = [argv[0], ...argv.slice(3)];   // yarn workspace web test
  }
  return { at, argv };
}

const globs = new Map();
function glob(p) {
  if (!globs.has(p)) globs.set(p, new RegExp(`^${p.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`));
  return globs.get(p);
}

// The arguments after a rule's words, or null if it doesn't match.
function after(pattern, argv) {
  const pat = pattern.trim().split(/\s+/);
  for (let k = 0; k < pat.length; k++) {
    if (pat[k] === '$') return argv.length === k ? [] : null;
    const word = k === 0 ? base(argv[0]) : argv[k];
    if (word === undefined || !glob(pat[k]).test(word)) return null;
  }
  return argv.slice(pat.length);
}

// The resource a command needs, or null.
function resourceFor(argv, rules) {
  for (const rule of Object.values(rules)) {
    if (!rule || !rule.res) continue;
    const rest = [].concat(rule.match).map(p => after(p, argv)).find(Boolean);
    if (!rest) continue;
    if (rule.unless?.some(u => rest.includes(u)) || rule.reads?.(rest)) continue;
    if (rule.with && !rule.with.some(a => argv.some(x => glob(a).test(x)))) continue;
    return typeof rule.res === 'function' ? rule.res(argv) : String(rule.res);
  }
  return null;
}

// The rules after ~/.dibs/config.json's guard.rules: a name set to false
// switches a built-in off, anything else adds or replaces one.
export function rulesFrom(guardCfg) {
  return { ...RULES, ...(guardCfg?.rules || {}) };
}

// A ~ inside a word stays as typed (Windows short names: C:/Users/RUNNER~1); only a leading one expands.
const quote = s => (/^[\w@%+=:,./-][\w@%+=:,./~-]*$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

// Where the agent's own words go in the line the hook hands back. dibs run takes
// only plain words a person can follow (src/declare.mjs), which the hook can't
// make up, and refuses this placeholder if it's sent as it is.
export const ASK = '<what this does and why, in plain words>';

// What to do with a command: null to leave it alone, or the command to run
// instead and what was caught.
export function check(cmd, { rules = RULES, dibs = 'dibs' } = {}) {
  if (typeof cmd !== 'string') return null;
  const segs = split(cmd);
  if (!segs) return null;
  // dibs calls themselves are left alone, and what a `dibs hold` on this line
  // takes covers the commands after it. Anything else heavy on the line, before
  // or after a dibs call, still needs its turn.
  const held = new Set();
  const hits = [];
  for (const c of segs.map(peel).filter(Boolean)) {
    if (c.argv[0] === 'export' && c.argv.some(a => OFF.test(a))) break;   // export DIBS_GUARD=off: the rest of the line
    if (['dibs', 'dibs.mjs', 'dibs-guard.mjs'].includes(base(c.argv[0] || ''))) {
      if (c.argv[1] === 'hold') for (const r of c.argv.slice(2).filter(a => !a.startsWith('-'))) resList(r).forEach(x => held.add(x));
      continue;
    }
    const res = resourceFor(c.argv, rules);
    if (res && !res.split(',').every(r => held.has(r))) hits.push({ at: c.at, res, what: c.argv.slice(0, 3).join(' ') });
  }
  if (!hits.length) return null;
  // $SIM is only set inside the run, so a command that reads it goes to sh -c
  // whole, under one lease for everything it needs.
  if (/\$\{?SIM(_NAME)?\b/.test(cmd)) {
    const res = [...new Set(hits.flatMap(h => h.res.split(',')))].join(',');
    return { command: `${dibs} run ${res} -m ${quote(ASK)} -- sh -c ${quote(cmd)}`, hits };
  }
  let out = cmd;
  for (const h of [...hits].sort((a, b) => b.at - a.at)) out = `${out.slice(0, h.at)}${dibs} run ${h.res} -m ${quote(ASK)} -- ${out.slice(h.at)}`;
  return { command: out, hits };
}

// The hook never stops a session over its own failure, but leaves one line
// here so the failure isn't invisible. Writing it may fail too; nothing to do then.
// Where in dibs it broke and on what kind of call, never the command itself
// (it can hold secrets): enough to find the bug, as `dibs alerts` reports it.
export function logError(e, input) {
  // A full disk is no bug in dibs: the call goes through, and the board already says the disk is full.
  if (e?.code === 'ENOSPC' || e?.code === 'EDQUOT') return;
  const at = String(e?.stack || '').split('\n').find(l => l.includes('/src/'))?.match(/\/(src\/[\w.]+:\d+)/)?.[1];
  const on = input?.hook_event_name ? ` [${input.hook_event_name}${input.tool_name ? ` ${input.tool_name}` : ''}]` : '';
  try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${String(e?.message || e).split('\n')[0]}${at ? ` at ${at}` : ''}${on}\n`); } catch {}
}

export function dibsConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') logError(`${CONFIG}: ${e.message}`); return {}; }
}
export const guardConfig = () => dibsConfig().guard ?? {};

// Subagent spawns, starts and stops go to the subagent limit (src/agents.mjs),
// loaded only for those: a Bash call still pays for this module alone.
const AGENT_EVENT = input => ['Agent', 'Task'].includes(input?.tool_name) || ['SubagentStart', 'SubagentStop'].includes(input?.hook_event_name);

// A Bash command that may be a milestone for the trail (src/trailnote.mjs, loaded only for these):
// a commit, push, merge or tag, a GitHub release or pull request, an upload to App Store Connect,
// a publish. Loose on purpose: a near miss costs one small module, a miss costs the person a line.
const TRAIL_HINT = /\bgit\b[^\n;|&]*\b(commit|push|merge|tag)\b|\bgh\s+(release|pr)\s|-exportArchive|\baltool\b|\basc\s+(builds\s+upload|publish)\b|\bfastlane\b|\beas\s+submit\b|\b(npm|pnpm|yarn)\b[^\n;|&]*\bpublish\b/;
// A Bash command that may merge or push: the review gate (src/reviewgate.mjs, loaded only for these)
// checks whether the project asks for an approving review first. Loose on purpose: a near miss costs
// one small module and a few file reads, a miss lets an unreviewed change into main.
export const SIM_HINT = /\bsimctl\b[^\n]*\b(create|clone|erase)\b/;
const MERGE_HINT = /\bgit\b[^\n;|&]*\b(merge|push)\b|\bgh\b[^\n;|&]*\bpr\s+merge\b/;
// A Bash command that may be a one-way door (src/doors.mjs, loaded only for these, and only when the
// person turned dibs doors on). Loose on purpose: a near miss costs one small module.
export const DOOR_HINT = /\bpush\b|deploy|publish|promote|altool|\basc\b|-exportArchive|fastlane|\beas\b|upload|\brm\b|drop|truncate|delete|reset|restore|destroy|\bbuy\b|purchase|register|--live|\brelease\b/i;

// `dibs` when it's on PATH, so the rewritten command reads the way agents
// write it; otherwise this copy's full path.
export function dibsCommand() {
  for (const dir of (process.env.PATH || '').split(path.delimiter))
    if (dir && fs.existsSync(path.join(dir, 'dibs'))) return 'dibs';
  return viaNode(path.join(ROOT, 'bin', 'dibs.mjs'));
}

// A heavy command outside dibs is turned away with the dibs run line to send
// instead. Before 0.0.191 a bypassPermissions session's command was rewritten
// and let through, labelled "guard: <its command>"; now every run says in plain
// words what it does (src/declare.mjs), and only the agent knows that, so the
// hook never runs anything for it. A denial is an ordinary answer: the agent
// sends the line again with its own words, through the normal permission checks.
// guard.rewrite in config.json is no longer read.
// "guard": false in config.json (or guard.commands false) switches off only
// the heavy-command half; file leases stay enforced unless guard.files is false.
export function respond(input, guardCfg = {}, dibs = 'dibs') {
  // Codex (and OpenCode) edit through one patch: each file it touches is checked as a Write.
  if (input?.tool_name === 'apply_patch') {
    for (const file of patchFiles(input.tool_input?.command)) {
      const r = respond({ ...input, tool_name: 'Write', tool_input: { file_path: file } }, guardCfg, dibs);
      if (r) return r;
    }
    return null;
  }
  // Another session's file lease (src/files.mjs) turns a write away before anything else.
  // So does a delete in another session's temp folder, whatever the config says: it's the person's rule.
  const leased = tmpGuard(input, split) || (guardCfg?.files === false ? null : fileGuard(input, split));
  if (leased || input?.tool_name !== 'Bash' || guardCfg === false || guardCfg?.commands === false) return leased;
  const plan = check(input.tool_input?.command, { rules: rulesFrom(guardCfg), dibs });
  if (!plan) return null;
  const what = [...new Set(plan.hits.map(h => h.what.split(' ')[0]))].join(', ');
  return { hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: `dibs guard: ${what} has to take its turn through dibs, or it collides with other agents. Run it through dibs, with -m in your own plain words`
      + ` saying what it does and why (the person reads them; "run the login tests after fixing the redirect", not "npm test"):\n  ${plan.command}\n`
      + 'Put the same words in the tool call\'s description: if the person is asked to approve this, that\'s what tells them what it is.\n'
      + `If it takes under 15 seconds, say so and it starts at once, past the line: dibs run ${plan.hits[0].res} --quick -m ...\n`
      + 'DIBS_GUARD=off in front is for a quick read that builds, boots, tests and deploys nothing. A short test goes with --quick instead.',
  } };
}

// The files a patch in Codex's apply_patch format adds, changes, deletes or moves to.
const PATCH_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/;
export function patchFiles(text) {
  if (typeof text !== 'string') return [];
  return text.split(/\r?\n/).map(l => l.match(PATCH_FILE)?.[1].trim()).filter(Boolean);
}

// Which agent tool sent the call. Codex sends Claude Code's format (its calls carry
// turn_id, and it edits with apply_patch); Gemini CLI, Cursor and the OpenCode plugin
// are told apart by their own event names and fields (src/vendors.mjs reads them).
export function vendorOf(input, env = process.env) {
  const ev = input?.hook_event_name;
  if (typeof ev !== 'string') return 'claude';
  if (ev.startsWith('opencode.')) return 'opencode';
  if ('cursor_version' in input || /^[a-z]/.test(ev)) return 'cursor';
  if (ev === 'BeforeTool' || ev === 'AfterTool' || (ev === 'SessionStart' && (env.GEMINI_SESSION_ID || 'timestamp' in input))) return 'gemini';
  // Codex's SessionStart has no turn_id; its transcript is a rollout-*.jsonl (Codex 0.167.1, captured).
  if ('turn_id' in input || input.tool_name === 'apply_patch' || /[\\/]rollout-[^\\/]*\.jsonl$/.test(String(input.transcript_path || ''))) return 'codex';
  return 'claude';
}

const STOP_EVENT = input => ['Stop', 'SubagentStop'].includes(input?.hook_event_name);
const START_EVENT = input => ['SessionStart', 'SubagentStart'].includes(input?.hook_event_name);

// Whether the person has a message waiting for the agent making this call
// (src/talk.mjs). With none queued anywhere the file doesn't exist.
function queuedFor(input) {
  if (typeof input?.session_id !== 'string' || input.hook_event_name === 'SubagentStart') return false;
  try { return (JSON.parse(fs.readFileSync(INBOX, 'utf8'))[input.session_id] || []).includes(input.agent_id || 'main'); }
  catch { return false; }
}

// Whether a stopping subagent has a thread to mark ended. Most never talked,
// and talk.mjs loads most of dibs, so look for its id in the file first.
function talked(input) {
  if (typeof input.agent_id !== 'string' || !input.agent_id) return false;
  try { return fs.readFileSync(MESSAGES, 'utf8').includes(JSON.stringify(input.agent_id)); } catch { return false; }
}

// A main agent ending its turn with no dibs listen running is kept going to start one, so it
// never has to remember: a message sent while it waits wakes it. Claude Code (2.1.3xx) lists the
// session's running background tasks at a stop, which says it outright; older versions don't,
// so then listeners.json does. Never for a subagent or teammate (agent_id: Stop is the main
// thread's, but a stray one costs nothing to skip), never on the continuation a stop hook caused
// (stop_hook_active: at most once a turn), never for Codex (turn_id) or the SDK and -p (their
// background tasks die with the run), and at most REARM_MAX stops in a row with no listener
// starting in between. Claude Code fires no Stop for an interrupt or a session that's ending.
// Returns the line to keep the agent going with, or null.
// Only a session that has used dibs, listened before, or was just handed a message (talking): agents that
// never touched dibs were asked for a listener at every stop (five of eleven said so, 2026-12-25).
const usedDibs = sid => { try { return JSON.parse(fs.readFileSync(FIRST_USE, 'utf8')).some(k => String(k).startsWith(`${sid}|`)); } catch { return false; } };
function rearm(input, talking, pushed, env = process.env) {
  if (input?.hook_event_name !== 'Stop' || input.stop_hook_active || input.agent_id || 'turn_id' in input) return null;
  const sid = input.session_id;
  if (typeof sid !== 'string' || !sid) return null;
  if (/^sdk-/.test(env.CLAUDE_CODE_ENTRYPOINT || '') || /^(1|true|yes|on)$/i.test(env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS || '')) return null;
  // Claude Code wakes this one for a message by itself (src/ears.mjs).
  if (pushed) return null;
  let l = null;
  try { l = JSON.parse(fs.readFileSync(LISTENERS, 'utf8'))[`${sid}|main`] || null; } catch {}
  if (!l && !talking && !usedDibs(sid)) return null;
  const listed = Array.isArray(input.background_tasks);
  if (listed && input.background_tasks.some(t => LISTEN_CMD.test(String(t?.command || '')))) return null;
  // A dibs listen --stream may run under a monitor, which the list of background tasks needn't name.
  if ((!listed || l?.stream) && Number.isInteger(l?.pid)) {
    try { process.kill(l.pid, 0); return null; } catch (e) { if (e.code !== 'ESRCH') return null; }
  }
  let told = {};
  try { told = JSON.parse(fs.readFileSync(REARMED, 'utf8')); } catch {}
  const last = told[sid];
  // A listener that started since the last time counts the stops from zero again.
  const n = last && !(l?.at > last.at) ? last.n : 0;
  if (n >= REARM_MAX) return null;
  delete told[sid];
  told[sid] = { n: n + 1, at: Date.now() };
  const keys = Object.keys(told);
  for (const k of keys.slice(0, Math.max(0, keys.length - REMIND_KEEP))) delete told[k];
  fs.mkdirSync(DIBS_HOME, { recursive: true });
  fs.writeFileSync(`${REARMED}.${process.pid}`, JSON.stringify(told));
  fs.renameSync(`${REARMED}.${process.pid}`, REARMED);
  return 'dibs: no dibs listen is running for you, so a message sent while you wait can\'t wake you. ' +
    'Before you end your turn, start it with the Bash tool and run_in_background: dibs listen';
}

// The re-arm line added to a stop's answer: alone, or after the messages handed over at that stop.
// additionalContext keeps the agent going without the "blocking error" a decision: 'block' shows.
function withRearm(input, out, pushed) {
  const prev = out?.hookSpecificOutput?.additionalContext;
  const line = rearm(input, !!prev, pushed);
  if (!line) return out;
  return { ...out, hookSpecificOutput: { ...out?.hookSpecificOutput, hookEventName: 'Stop', additionalContext: [prev, line].filter(Boolean).join('\n\n') } };
}

// Whether this Bash call is the session's first use of dibs that hasn't been told the rest of
// the rules yet: a dibs command, or a heavy command the guard turned away. Claude Code only:
// the other tools hear every rule at their start (src/vendors.mjs).
function firstUse(input, out) {
  if (input?.tool_name !== 'Bash' || typeof input.session_id !== 'string' || !input.session_id) return false;
  const turned = /has to take its turn through dibs/.test(out?.hookSpecificOutput?.permissionDecisionReason || '');
  if (!turned && !DIBS_CALL.test(String(input.tool_input?.command || ''))) return false;
  try { return !JSON.parse(fs.readFileSync(FIRST_USE, 'utf8')).includes(`${input.session_id}|${input.agent_id || 'main'}`); } catch { return true; }
}

// The hook itself: Claude Code's JSON on stdin, a decision on stdout. Any
// failure prints nothing, which leaves the command to the normal permission flow.
export async function hook() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch (e) { return logError(e, null); }
  const out = await decide(input);
  if (out) process.stdout.write(JSON.stringify(out) + '\n');
}

// A command or an edit that holds a stored secret's value would leave it in the transcript, the
// shell history or a file. Turned away with the way to use it unseen (src/vault.mjs).
const WRITES = { Bash: ti => [ti.command], Write: ti => [ti.content], Edit: ti => [ti.new_string], MultiEdit: ti => (ti.edits || []).map(e => e?.new_string),
  NotebookEdit: ti => [ti.new_source] };
async function secretGuard(input) {
  const texts = WRITES[input?.tool_name];
  if (!texts || !fs.existsSync(PRINTS)) return null;
  const { find } = await import('./prints.mjs');
  const names = [...new Set(texts(input.tool_input || {}).filter(t => typeof t === 'string').flatMap(t => find(t).map(h => h.name)))];
  if (!names.length) return null;
  const n = names[0];
  const why = input.tool_name === 'Bash'
    ? `this command has the value of the secret ${names.join(', ')} in it, so it would sit in your transcript and the shell's history. Use it without seeing it:\n  dibs secret run ${names.join(',')} -- <the command, reading $${n}>`
    : `this edit writes the value of the secret ${names.join(', ')} into ${input.tool_input?.file_path || input.tool_input?.notebook_path || 'a file'}. Read it at run time instead (dibs secret run ${n} -- <command reading $${n}>), or ask the person where it belongs.`;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `dibs guard: ${why}` } };
}

// Which T3 Code thread a session is gets noted once, so the page can say who started whom
// (src/starter.mjs, loaded only then). Subagents share their lead's session.
function newThread(input) {
  const id = process.env.T3CODE_THREAD_ID;
  if (!id || input?.agent_id || typeof input?.session_id !== 'string') return false;
  try { return JSON.parse(fs.readFileSync(T3_THREADS, 'utf8'))[input.session_id] !== id; } catch { return true; }
}

// What the hook answers for one event, or null to say nothing. The resident
// guard (src/guardd.mjs) runs this too, in a fresh worker per call.
export async function decide(input) {
  const vendor = vendorOf(input);
  // Gemini CLI, Cursor and OpenCode: the same rules, read from and answered in their own formats.
  if (vendor !== 'claude' && vendor !== 'codex') {
    try { return await (await import('./vendors.mjs')).decideFor(vendor, input); } catch (e) { logError(e, input); return null; }
  }
  let out = null;
  // config.json, read once for the whole call.
  let cfg = null;
  const conf = () => (cfg ??= dibsConfig());
  const gcfg = () => conf().guard ?? {};
  try {
    if (AGENT_EVENT(input)) out = (await import('./agents.mjs')).agentHook(input, conf());
    else if (!STOP_EVENT(input) && !START_EVENT(input)) out = (await secretGuard(input)) || respond(input, gcfg(), dibsCommand());
  } catch (e) { logError(e, input); }
  try { if (newThread(input)) (await import('./starter.mjs')).noteThread(input.session_id); } catch (e) { logError(e, input); }
  const cmd = input?.tool_name === 'Bash' ? input.tool_input?.command || '' : '';
  const denied = () => out?.hookSpecificOutput?.permissionDecision === 'deny';
  // A pkill, a killall or a kill with a looked-up list that would end processes this session didn't start.
  try {
    if (cmd && KILL_HINT.test(cmd) && !denied() && gcfg().kills !== false) out = (await import('./kills.mjs')).gate(input) || out;
  } catch (e) { logError(e, input); }
  // Making or erasing a simulator, where dibs keeps a few to borrow.
  try {
    if (cmd && SIM_HINT.test(cmd) && !denied() && gcfg().sims !== false) out = (await import('./newsim.mjs')).gate(input, split) || out;
  } catch (e) { logError(e, input); }
  // A merge into main, or a push to it, with no approving review, where the project asks for one, is turned away
  // before it runs. A call already turned away stays as it is.
  try {
    if (cmd && MERGE_HINT.test(cmd) && !denied() && gcfg().reviews !== false) out = (await import('./reviewgate.mjs')).gate(input, split) || out;
  } catch (e) { logError(e, input); }
  // A command that can't be undone waits for the person's yes, when they turned dibs doors on. Last of
  // the checks, so a once-only yes is used up only by a command that goes ahead.
  try {
    if (cmd && conf().doors?.on === true && DOOR_HINT.test(cmd) && !denied()) out = (await import('./doors.mjs')).gate(input, split, conf(), { vendor }) || out;
  } catch (e) { logError(e, input); }
  // What may be a milestone goes on the trail, unless the guard turned the command away: then it never runs.
  try {
    if (cmd && TRAIL_HINT.test(cmd) && !denied() && gcfg().trail !== false) (await import('./trailnote.mjs')).note(input, split);
  } catch (e) { logError(e, input); }
  // A command that writes or deletes in a folder another agent wrote into lately hears who (src/files.mjs).
  try {
    if (out?.hookSpecificOutput?.permissionDecision !== 'deny' && guardConfig()?.files !== false) {
      const nudge = sharedNudge(input, split);
      if (nudge) out = { ...out, hookSpecificOutput: { hookEventName: 'PreToolUse', ...out?.hookSpecificOutput, additionalContext: [out?.hookSpecificOutput?.additionalContext, nudge].filter(Boolean).join('\n\n') } };
    }
  } catch (e) { logError(e, input); }
  let pushed = false;
  try { if (vendor === 'claude' && !input.agent_id && ['Stop', 'SessionStart'].includes(input?.hook_event_name)) pushed = (await import('./wake.mjs')).pushes(input.session_id); } catch (e) { logError(e, input); }
  // A new session, or a subagent's first start, hears the few rules that keep it out of trouble (src/primer.mjs).
  try { if (START_EVENT(input)) out = (await import('./primer.mjs')).primer(input, out, { pushed }); } catch (e) { logError(e, input); }
  try {
    if (queuedFor(input)) out = (await import('./talk.mjs')).deliver(input, out);
    else if (input?.hook_event_name === 'SubagentStop' && talked(input)) (await import('./talk.mjs')).finished(input);
  } catch (e) { logError(e, input); }
  // The first dibs call of a session (or a subagent) hears the rules it didn't need at its start.
  try { if (vendor === 'claude' && firstUse(input, out)) out = (await import('./primer.mjs')).firstUse(input, out); } catch (e) { logError(e, input); }
  try { out = withRearm(input, out, pushed); } catch (e) { logError(e, input); }
  // A Codex session isn't one Claude Code knows, so its messages wait under its name, as for a terminal's.
  try { if (vendor === 'codex') out = await (await import('./vendors.mjs')).codexAnswer(input, out); } catch (e) { logError(e, input); }
  return out;
}

// Cursor's hooks.json leaves type out; it means a command there.
const isGuard = h => (h?.type ?? 'command') === 'command' && /dibs-(guard\.mjs|ear)['"]?$|\bdibs(\.mjs)?['"]? guard['"]?$/.test(String(h?.command || '').trim());

export function readSettings(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { throw new Error(`${file} isn't valid JSON; not touching it`); }
}

// Back up the old file once per change, then swap the new one in whole.
// Returns where the backup went, if there was a file to back up.
export function writeSettings(file, s) {
  const had = fs.existsSync(file);
  const real = had ? fs.realpathSync(file) : file;
  fs.mkdirSync(path.dirname(real), { recursive: true });
  if (had) fs.copyFileSync(real, `${file}.dibs-backup`);
  const tmp = `${real}.dibs-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', { mode: had ? fs.statSync(real).mode & 0o777 : 0o600 });
  fs.renameSync(tmp, real);
  return had ? `${file}.dibs-backup` : null;
}

// Where the hook goes: Bash and the edit tools for the guard and file leases;
// the Agent tool (Task in older Claude Code) and subagent starts and stops for
// the subagent limit. No matcher on those two: agents.mjs sorts out which
// subagents count.
// Stop (no matcher: it takes none) hands the person's messages to an agent
// about to end its turn; SubagentStop does the same for subagents.
// SessionStart (no matcher: startup, resume, clear and compact all need it) tells a session the rules.
const ENTRIES = [['PreToolUse', 'Bash|Edit|Write|MultiEdit|NotebookEdit'], ['PreToolUse', 'Agent|Task'], ['SubagentStart', null], ['SubagentStop', null], ['Stop', null],
  ['SessionStart', null], ...(WIN ? [] : [['Stop', null, 'ear'], ['SessionStart', null, 'ear']])];
// bin/dibs-ear, which keeps an idle agent reachable: in the background, and it wakes the agent when it
// exits 2 (asyncRewake). Its week is how long an agent can sit idle and still hear a message.
const EAR_LIFE = 7 * 86400;
const earCommand = command => (/dibs-guard\.mjs/.test(command) ? command.replace(/^node /, '').replace('dibs-guard.mjs', 'dibs-ear') : quote(path.join(ROOT, 'bin', 'dibs-ear')));

// A tool's hook file: its events and matchers, one handler, and whether its groups
// hold a list of handlers (Claude Code, Codex, Gemini CLI) or are the handler (Cursor).
// src/vendors.mjs has the others.
export const CLAUDE = { name: 'Claude Code', entries: ENTRIES, handler: (command, kind) => (kind === 'ear' ? { type: 'command', command: earCommand(command), asyncRewake: true, timeout: EAR_LIFE } : { type: 'command', command, timeout: 5 }) };
const events = t => [...new Set(t.entries.map(e => e[0]))];
const handlers = (t, g) => (t.flat ? [g].filter(isGuard) : Array.isArray(g?.hooks) ? g.hooks.filter(isGuard) : []);

// Take our hook out of every event, dropping groups and lists it leaves empty.
function strip(s, t = CLAUDE) {
  let found = false;
  for (const ev of events(t)) {
    const groups = s.hooks?.[ev];
    if (!Array.isArray(groups)) continue;
    const kept = [];
    for (const g of groups) {
      if (t.flat) { if (isGuard(g)) found = true; else kept.push(g); continue; }
      const hs = Array.isArray(g?.hooks) ? g.hooks.filter(h => !isGuard(h)) : g?.hooks;
      if (Array.isArray(g?.hooks) && hs.length !== g.hooks.length) found = true;
      if (!Array.isArray(hs) || hs.length) kept.push(Array.isArray(g?.hooks) ? { ...g, hooks: hs } : g);
    }
    if (kept.length) s.hooks[ev] = kept;
    else delete s.hooks[ev];
  }
  if (s.hooks && !Object.keys(s.hooks).length) delete s.hooks;
  return found;
}

export const MATCHER = ENTRIES[0][1];

// Our groups in one event.
const ours = (s, ev, t = CLAUDE) => (Array.isArray(s.hooks?.[ev]) ? s.hooks[ev] : []).filter(g => handlers(t, g).length);
// Every entry there with this command, and nothing else of ours: an older
// install (Bash alone, or no subagent events) is replaced, not added to.
const complete = (s, command, t = CLAUDE) => events(t).every(ev => ours(s, ev, t).length === t.entries.filter(e => e[0] === ev).length)
  && t.entries.every(([ev, matcher, kind]) => ours(s, ev, t).some(g => (g.matcher ?? null) === matcher && handlers(t, g).some(h => h.command === t.handler(command, kind).command)));

export function installed(file = SETTINGS, t = CLAUDE) {
  return ours(readSettings(file), t.entries[0][0], t).flatMap(g => handlers(t, g))[0] || null;
}

export const HOOK_COMMAND = viaNode(HOOK_BIN);

export function install(file = SETTINGS, command = HOOK_COMMAND, t = CLAUDE) {
  const s = readSettings(file);
  const had = installed(file, t);
  if (complete(s, command, t)) return `already installed in ${file}`;
  strip(s, t);
  Object.assign(s, { ...t.top, ...s });
  s.hooks ||= {};
  for (const [ev, matcher, kind] of t.entries) {
    const m = matcher ? { matcher } : {};
    (s.hooks[ev] ||= []).push(t.flat ? { ...m, ...t.handler(command) } : { ...m, hooks: [t.handler(command, kind)] });
  }
  const backup = writeSettings(file, s);
  return `${had ? 'updated' : 'installed'} in ${file}${backup ? ` (old file in ${backup})` : ''}`;
}

export function remove(file = SETTINGS, t = CLAUDE) {
  const s = readSettings(file);
  if (!strip(s, t)) return null;
  writeSettings(file, s);
  return `removed from ${file} (old file in ${file}.dibs-backup)`;
}

// Whether the hook in file is this version's whole set of entries.
export const isComplete = (file = SETTINGS, t = CLAUDE) => { const h = installed(file, t); return !!h && complete(readSettings(file), h.command, t); };

const USAGE = `dibs guard: catch heavy commands an agent runs outside dibs, turn away edits to files another session leased, cap subagents running at once when you set a limit, and hand agents the person's messages (dibs tell). A hook for Claude Code, Codex, Gemini CLI and Cursor, and a plugin for OpenCode
  dibs guard install [--for tools] [--settings file]   add the hook to ~/.claude/settings.json (backup kept)
         --for codex,gemini,cursor,opencode (and claude): each tool's own hooks file instead, or OpenCode's plugins folder
  dibs guard remove [--for tools] [--settings file]    take it out again
  dibs guard status [--for tools] [--settings file] [--json]   which tools it covers (exit 1 if none; --json always exits 0)
  dibs guard check "<command>"           what the hook would do with a command
  dibs guard serve                       answer the hook from one running process (dibs service install guard keeps it up)
The hook reads Claude Code's JSON on stdin (or Codex's, Gemini CLI's, Cursor's): dibs guard < input.json`;

// What `dibs guard status --json` prints, for dibs web too. tools: the other agent tools, when asked for.
export function guardJson(file = SETTINGS, tools = null) {
  const h = installed(file);
  const s = readSettings(file);
  const agents = dibsConfig().agents;
  return { installed: !!h, file, command: h?.command ?? null, complete: !!h && complete(s, h.command),
    matchers: events(CLAUDE).flatMap(ev => ours(s, ev).map(g => ({ event: ev, matcher: g.matcher ?? null }))),
    // Always never since 0.0.191 (respond): kept because the Mac app reads it.
    rewrite: 'never',
    subagents: Number(agents?.slots) > 0 ? { slots: Number(agents.slots) } : null, ...(tools && { tools }) };
}

// The Claude Code half of dibs guard status.
function claudeStatus(file, h) {
  const agents = dibsConfig().agents;
  if (!h) return `dibs guard is off: it isn't in ${file}. Turn it on: dibs guard install`;
  return [`dibs guard is on (in ${file}).`,
    `  Heavy commands an agent runs outside dibs: ${guardConfig() === false || guardConfig().commands === false ? 'let through (switched off in config.json)' : 'turned away, with the dibs run line to send instead'}.`,
    `  Edits to files another agent reserved: ${guardConfig().files === false ? 'let through (guard.files is false in config.json)' : 'turned away'}.`,
    '  New sessions and subagents: told in a few lines how to use dibs. Messages from the person (dibs tell) and notices about their own jobs: handed over on their next tool call.',
    `  Merges into main and pushes to it in a repo whose .dibs.json says "reviewBeforeMerge": ${guardConfig().reviews === false ? 'let through (guard.reviews is false in config.json)' : 'turned away until another agent approves that commit (dibs review)'}.`,
    `  Subagents: ${Number(agents?.slots) > 0 ? `at most ${agents.slots} at once across every session` : 'no limit (set agents.slots in config.json to add one)'}.`,
    ...(complete(readSettings(file), h.command) ? [] : ['  This is an older install without the file checks, the subagent limit, messages from the person or the new-session primer. Add them: dibs guard install']),
    `  The hook: ${h.command}`].join('\n');
}

// One line for each other tool.
const toolLine = st => (st.installed
  ? `${st.name}: on (in ${st.file}).${st.complete ? '' : ` An older install: dibs guard install --for ${st.tool}.`}${st.note ? ` ${st.note}.` : ''}`
  : st.viaClaude ? `${st.name}: on through the Claude Code hook (cursor-agent runs the hooks in Claude Code's settings.json too). ${st.note}.`
    : `${st.name}: off. Turn it on: dibs guard install --for ${st.tool}`);

// dibs guard [install|remove|status|check]. With no verb and JSON piped in, be the hook.
export async function guard(args) {
  const reply = (msg, code = 0) => { (code ? process.stderr : process.stdout).write(`${msg}\n`); process.exitCode = code; };
  const at = args.indexOf('--settings');
  const given = at >= 0 ? args[at + 1] : null;
  if (at >= 0 && !given) return reply('--settings needs a path', 2);
  const fi = args.indexOf('--for');
  const tools = fi >= 0 ? String(args[fi + 1] || '').split(',').filter(Boolean) : null;
  const verb = args[0];
  try {
    if (!verb) return process.stdin.isTTY ? reply(USAGE) : hook();
    if (verb === 'serve') return import('./guardd.mjs').then(m => m.serveGuard());
    if (verb === 'check') {
      const plan = check(args.slice(1).join(' '), { rules: rulesFrom(guardConfig()) });
      const cmd = args.slice(1).join(' ');
      const why = !plan && KILL_HINT.test(cmd) ? (await import('./kills.mjs')).refusal(cmd, { sid: process.env.CLAUDE_CODE_SESSION_ID }) : null;
      return reply(plan ? `${plan.hits.map(h => h.res).join(' + ')}: ${plan.command}` : why || 'leave alone');
    }
    if (!['install', 'remove', 'status'].includes(verb)) return reply(USAGE, 2);
    const v = await import('./vendors.mjs');
    const known = ['claude', ...v.NAMES];
    if (tools && (!tools.length || tools.some(x => !known.includes(x)))) return reply(`--for takes ${known.join(', ')}, or several with commas`, 2);
    if (given && tools?.length > 1) return reply('--settings names one file: give --for one tool with it', 2);
    const only = tools || ['claude'];
    // --settings names Claude Code's file, or the one tool --for names.
    const fileOf = x => (given && (tools ? tools[0] === x : x === 'claude') ? given : x === 'claude' ? SETTINGS : v.TOOLS[x].file());
    if (verb === 'install') return reply(only.map(x => `dibs guard${x === 'claude' ? '' : ` for ${v.TOOLS[x].name}`}: ${x === 'claude' ? install(fileOf(x)) : v.installFor(x, fileOf(x))}`
      + (v.TOOLS[x]?.note ? `. ${v.TOOLS[x].note}` : '')).join('\n'));
    if (verb === 'remove') {
      const done = only.map(x => [x, x === 'claude' ? remove(fileOf(x)) : v.removeFor(x, fileOf(x))]);
      const lines = done.map(([x, r]) => `dibs guard${x === 'claude' ? '' : ` for ${v.TOOLS[x].name}`}: ${r || `not installed in ${fileOf(x)}`}`);
      return reply(lines.join('\n'), done.every(([, r]) => r) ? 0 : 1);
    }
    // status: Claude Code first, as before, then each other tool; with --for, only those.
    const shown = tools || known;
    const others = shown.filter(x => x !== 'claude').map(x => v.statusFor(x, fileOf(x)));
    const file = fileOf('claude');
    const h = installed(file);
    if (args.includes('--json')) return reply(JSON.stringify(guardJson(file, others), null, 1));
    const lines = [...(shown.includes('claude') ? [claudeStatus(file, h)] : []), ...others.map(st => (tools ? '' : '  ') + toolLine(st))];
    if (!tools && others.length) lines.splice(1, 0, 'Other agent tools:');
    const any = (shown.includes('claude') && h) || others.some(st => st.installed || st.viaClaude);
    return reply(lines.join('\n'), any ? 0 : 1);
  } catch (e) { return reply(`dibs guard: ${e.message}`, 1); }
}
