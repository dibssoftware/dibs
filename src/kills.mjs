// The kill rule: the guard hook's check that a command ending processes by what they're called ends only ones
// this session started. pkill, killall, and kill with a list it looks up (kill $(pgrep x), ps | grep | xargs kill).
//
// On 2026-12-26 an agent ran pkill -f "cat$" -u $USER -n to stop its own stuck command. On macOS everything after
// the pattern is another pattern, so it ended every process with the person's name in its command line: five
// agents and a three-hour test run. Nobody reads that off the command, so this looks at what it matches: pgrep
// takes the same words and only lists. A pipeline is worked out from its read-only parts. Nothing here sends a
// signal or runs a word of the command that could do more than read.
//
// The hook loads this only for a Bash command that mentions kill, pkill or killall (src/guard.mjs), and it asks
// for processes only when one of them would look some up: kill 1234 costs nothing. Anything that breaks here lets the
// command through, like the rest of the hook. One dibs can read but not follow is turned away, and so is one it
// couldn't look at in time: a computer that busy is full of other agents' work, and trying again costs one call.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { split, closing } from './guard.mjs';
import { callerPid, KILL_HINT } from './util.mjs';
import { sessionFiles } from './proc.mjs';
import { AGENTS } from './platform.mjs';

const MAC = process.platform === 'darwin';
const HOME = process.env.DIBS_HOME || path.join(os.homedir(), '.dibs');
// All the looks of one call together. The resident guard lets a call through after 1.5 s (src/guardd.mjs), so this
// has to answer before that. One takes 10 to 50 ms, and lsof over 600 on a busy MacBook (2026-12-27).
const WAIT = 1100;
class Slow extends Error {}
let deadline = 0;
const NESTED = 4;       // sh -c inside dibs run inside eval: further down isn't followed
const NAMED = 3;        // of each kind, by name, in a refusal
const LISTED = 10;      // the session's own processes a refusal lists
const MARKED = 60;      // more matches than this and nobody asks whether each is a stray of this session

const ASSIGN = /^([A-Za-z_]\w*)=/;
const WORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'time', 'command', 'exec', 'builtin', 'nohup']);
const WRAPS = { sudo: ['-u', '-g', '-C', '-D', '-h', '-p', '-U', '-r', '-t', '-T'], nice: ['-n'], env: ['-u', '-C', '-S'], caffeinate: ['-t', '-w'],
  timeout: ['-s', '-k', '--signal', '--kill-after'], gtimeout: ['-s', '-k', '--signal', '--kill-after'],
  xargs: ['-I', '-J', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '-R', '-S'] };
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const SIGNALS = new Set(Object.keys(os.constants.signals).map(s => s.slice(3)));
const signalOf = a => { const m = /^-(?:SIG)?(\w+)$/i.exec(a || ''); return m && (/^\d+$/.test(m[1]) ? m[1] : SIGNALS.has(m[1].toUpperCase()) ? m[1].toUpperCase() : null); };
const base = s => s.slice(s.lastIndexOf('/') + 1);
const ints = text => text.split(/\s+/).filter(x => /^\d+$/.test(x)).map(Number);

function read(cmd, args, input) {
  const left = deadline - Date.now();
  if (left < 1) throw new Slow();
  const r = spawnSync(cmd, args, { encoding: 'utf8', input: input ?? '', timeout: left, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 ** 2, stdio: ['pipe', 'pipe', 'ignore'] });
  if (r.error) throw r.error.code === 'ETIMEDOUT' ? new Slow() : r.error;
  return r.stdout;
}

// ----- what a command would look up -----

// What a word comes to. search: it holds what a look at the processes printed. unseen: part of it can't be known
// from here. Names come from assignments in the same command (a Map of functions, so nothing is looked up until
// a kill needs it) or the hook's own environment.
function value(text, vars, opaque = true) {
  if (!opaque) return { text };
  let out = '', search = false, unseen = false;
  const add = r => { out += r.text ?? ''; search ||= !!r.search; unseen ||= !!r.unseen; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i], d = text[i + 1];
    if ((c === '$' || c === '<') && d === '(') { const k = closing(text, i + 1); if (k < 0) return { unseen: true }; add(printed(text.slice(i + 2, k), vars)); i = k; }
    else if (c === '`') { const k = text.indexOf('`', i + 1); if (k < 0) return { unseen: true }; add(printed(text.slice(i + 1, k), vars)); i = k; }
    else if (c === '$') {
      const m = /^\$(?:\{(\w+)\}|([A-Za-z_]\w*))/.exec(text.slice(i));
      if (m) {
        const n = m[1] || m[2], v = vars.get(n);
        add(v ? v() : process.env[n] != null ? { text: process.env[n] } : { unseen: true });
        i += m[0].length - 1;
      } else if (d && /[\w{!$?@*#-]/.test(d)) unseen = true;
      else out += c;   // the $ that ends a pattern
    }
    else out += c;
  }
  return { text: out, search, unseen };
}
const once = f => { let r; return () => (r ??= f()); };
// The words as the program gets them, null for one that can't be known.
const plain = (words, vars) => words.flatMap(w => { const v = value(w.text, vars, w.opaque); return v.unseen ? [null] : w.quoted || !w.opaque ? [v.text] : v.text.split(/\s+/).filter(Boolean); });

// A simple command without what's in front of it: { name, args, sudo, xargs }. Its assignments go in vars.
function peel(words, vars) {
  let i = 0, sudo = false, xargs = null;
  for (let w; (w = words[i]);) {
    const a = ASSIGN.exec(w.text);
    if (a) { const text = w.text.slice(a[0].length), op = w.opaque; vars.set(a[1], once(() => value(text, vars, op))); i++; continue; }
    if (w.opaque) break;
    const b = base(w.text);
    if (WORDS.has(w.text) && !w.quoted) { i++; continue; }
    if (!WRAPS[b]) break;
    const at = i++;
    while (words[i]?.text.startsWith('-')) i += WRAPS[b].includes(words[i].text) ? 2 : 1;
    if (b === 'timeout' || b === 'gtimeout') i++;
    if (b === 'sudo') sudo = true;
    if (b === 'xargs') xargs = words.slice(at + 1, i);
  }
  const w = words[i];
  return { name: w && !w.opaque ? base(w.text) : null, args: words.slice(i + 1), sudo, xargs };
}
const typed = seg => seg.filter(w => !w.redir);

// What a command inside $( ) or `` prints, when it's a look at the processes.
function printed(src, vars) {
  const segs = split(src);
  if (!segs) return { unseen: true };
  const lines = [];
  for (const seg of segs) { if (seg.pipe && lines.length) lines.at(-1).push(seg); else lines.push([seg]); }
  const all = lines.map(l => piped(l, vars));
  return { text: all.map(r => r.text ?? '').join('\n').trimEnd(), search: all.some(r => r.search), unseen: all.some(r => r.unseen) };
}

// What a pipeline prints. Only a look at the processes is followed: what cat server.pid prints is somebody's own list.
function piped(segs, vars) {
  const [first, ...rest] = segs.map(s => peel(typed(s), vars));
  if (first.name === 'echo' || first.name === 'printf') {
    const all = first.args.map(w => value(w.text, vars, w.opaque)), search = all.some(r => r.search);
    return through({ text: all.map(r => r.text ?? '').join(' '), search, unseen: all.some(r => r.unseen) }, rest, vars);
  }
  const args = LOOKS[first.name] ? plain(first.args, vars) : null;
  if (!args || GIVEN[first.name]?.(args)) return { unseen: true };
  const text = args.includes(null) ? null : LOOKS[first.name](args);
  return through({ text: text ?? '', search: true, unseen: text === null }, rest, vars);
}
function through(r, stages, vars) {
  for (const s of stages) {
    if (!r.search || r.unseen) return r;
    const args = plain(s.args, vars);
    const text = args.includes(null) ? null : FILTERS[s.name]?.(args, r.text) ?? null;
    r = { text: text ?? '', search: true, unseen: text === null };
  }
  return r;
}

// Children of a process given by number, or of $$ and $!: as deliberate as kill 1234.
const near = args => { const i = args.indexOf('-P'); return i >= 0 && args.slice(0, i).every(a => a?.startsWith('-')) && (args[i + 1] === null || Number(args[i + 1]) > 1); };
// Looks at processes given by number, so nothing is looked up by name.
const GIVEN = { pgrep: near, ps: args => args.some(a => /^-[A-Za-z]*p\d*$|^p$|^--pid|^\d+$/.test(a || '')), lsof: args => args.some(a => /^-a?p\d*$/.test(a || '')) };
// The commands that look at processes, run with the words they were given: each only reads. Null: too much to ask here.
const LOOKS = {
  pgrep: args => asked(args),
  pidof: args => read('pidof', args),
  ps: args => read('ps', args),
  // Without a port or a file it lists every open file on the machine, which takes seconds.
  lsof: args => (args.some(a => /^-\w*i/.test(a) || !a.startsWith('-')) ? read('lsof', ['-nP', ...args]) : null),
};
// pgrep and pkill leave out themselves and what they run under, which here is another process: those come out by hand.
function asked(args) {
  const text = read('pgrep', MAC ? ['-a', ...args] : args);
  if (!text || !MAC || args.some(a => /^-\w*a/.test(a))) return text;
  const above = new Set(line());
  return text.split('\n').filter(l => !above.has(Number(/^\s*(\d+)/.exec(l)?.[1]))).join('\n');
}

// The steps between a look and the kill, on the text so far. Null for a step this doesn't follow.
const FILTERS = {
  grep(args, text) {
    let pats = 0, i = 0;
    for (; i < args.length; i++) {
      if (/^-(e|-regexp)$/.test(args[i])) { pats++; i++; }
      else if (/^-[mABC]$/.test(args[i])) i++;
      else if (/^-[A-Za-z]*[fr]/.test(args[i]) || (args[i].startsWith('--') && !/^--(color|colour|line-buffered|invert-match|ignore-case|word-regexp)\b/.test(args[i]))) return null;
      else if (!args[i].startsWith('-') && ++pats > 1) return null;   // a file to search
    }
    return pats ? read('grep', args, text) : null;
  },
  egrep: (args, text) => FILTERS.grep(['-E', ...args], text),
  fgrep: (args, text) => FILTERS.grep(['-F', ...args], text),
  rg: (args, text) => FILTERS.grep(['-E', ...args], text),
  head: (args, text) => { const n = count(args); return n == null ? null : text.split('\n').slice(0, n).join('\n'); },
  tail: (args, text) => {
    const from = /^\+(\d+)$/.exec(args.at(-1) || '') || /^-n\+(\d+)$/.exec(args[0] || ''), l = text.replace(/\n$/, '').split('\n');
    if (from) return l.slice(from[1] - 1).join('\n');
    const n = count(args);
    return n == null ? null : n ? l.slice(-n).join('\n') : '';
  },
  cat: (args, text) => (args.length ? null : text),
  sort: (args, text) => (args.every(a => /^-[bdfghnru]+$|^-k ?[\d.,bdfghnr]+$|^[\d.,]+[nr]*$/.test(a) || a === '-k') ? read('sort', args, text) : null),
  uniq: (args, text) => (args.every(a => /^-[cdu]$/.test(a)) ? read('uniq', args, text) : null),
  cut: (args, text) => (args.every((a, i) => /^-[dfc]/.test(a) || /^-[dfc]$/.test(args[i - 1] || '')) ? read('cut', args, text) : null),
  tr: (args, text) => (args.length < 4 ? read('tr', args, text) : null),
  // awk can run commands, so only the usual shapes, read here: /a/ && !/b/ {print $2}, NR>1 {print $2}, $1=="x" {print $2}.
  awk(args, text) {
    const m = args.length === 1 && /^\s*([^{]*?)\s*\{\s*print\s+\$(\d+|NF)\s*;?\s*\}\s*$/.exec(args[0]);
    if (!m) return null;
    const tests = [];
    for (const t of m[1] ? m[1].split('&&').map(x => x.trim()) : []) {
      const re = /^(!?)\s*\/((?:[^/\\]|\\.)+)\/$/.exec(t), nr = /^NR\s*(==|>|>=|!=)\s*(\d+)$/.exec(t), f = /^\$(\d+)\s*(==|!=|~|!~)\s*(?:"([^"]*)"|\/((?:[^/\\]|\\.)+)\/)$/.exec(t);
      try {
        if (re) { const x = new RegExp(re[2]); tests.push(l => x.test(l) !== !!re[1]); }
        else if (nr) tests.push((l, w, n) => ({ '==': n === +nr[2], '>': n > +nr[2], '>=': n >= +nr[2], '!=': n !== +nr[2] })[nr[1]]);
        else if (f) { const x = f[2].endsWith('~') && new RegExp(f[4] ?? f[3]); tests.push((l, w) => { const v = +f[1] ? w[f[1] - 1] ?? '' : l; return (x ? x.test(v) : v === f[3]) !== f[2].startsWith('!'); }); }
        else return null;
      } catch { return null; }
    }
    return text.split('\n').filter(Boolean).map((l, n) => [l, l.trim().split(/\s+/), n + 1]).filter(([l, w, n]) => tests.every(t => t(l, w, n)))
      .map(([l, w]) => (m[2] === 'NF' ? w.at(-1) : m[2] === '0' ? l : w[m[2] - 1] ?? '')).join('\n');
  },
};
FILTERS.gawk = FILTERS.awk;
const count = args => { const m = !args.length ? [0, 10] : /^-n?\s*(\d+)$/.exec(args.length === 2 && args[0] === '-n' ? `-n${args[1]}` : args.length === 1 ? args[0] : ''); return m ? Number(m[1]) : null; };

// ----- what a command would end -----

// Every pkill, killall and looked-up kill in a command: { verb, pids } with what it matches now, or unseen.
function* aims(src, vars, depth = 0) {
  const segs = split(src);
  if (!segs || depth > NESTED) return;
  // while read p; do kill $p; done < <(pgrep x)
  const fed = segs.flatMap(s => s.filter(w => w.redir && w.opaque && w.text.startsWith('<('))).at(-1);
  let before = [];
  for (const seg of segs) {
    if (!seg.pipe) before = [];
    yield* one(typed(seg), vars, before, fed, depth);
    before.push(seg);
  }
}
function* one(words, vars, before, fed, depth) {
  if (words[0]?.text === 'for' && words[2]?.text === 'in') {
    const list = words.slice(3);
    vars.set(words[1].text, once(() => { const all = list.map(w => value(w.text, vars, w.opaque)); return { text: all.map(r => r.text ?? '').join(' '), search: all.some(r => r.search), unseen: all.some(r => r.unseen) }; }));
    return;
  }
  const { name, args, sudo, xargs } = peel(words, vars);
  const upstream = before.slice();
  if (name === 'export' || name === 'local' || name === 'declare' || name === 'readonly') peel(args.filter(w => ASSIGN.test(w.text)), vars);
  else if (name === 'read') {
    const names = args.filter(w => /^[A-Za-z_]\w*$/.test(w.text)).map(w => w.text);
    const src = once(() => (upstream.length ? piped(upstream, vars) : fed ? value(fed.text, vars) : { unseen: true }));
    names.forEach((n, k) => vars.set(n, once(() => {
      const r = src();
      if (names.length === 1 || !r.text) return r;
      return { ...r, text: r.text.split('\n').map(l => { const f = l.trim().split(/\s+/); return (k === names.length - 1 ? f.slice(k).join(' ') : f[k]) ?? ''; }).join('\n') };
    })));
  }
  else if (SHELLS.has(name)) {
    const k = args.findIndex(w => /^-[a-z]*c$/.test(w.text)), line = k >= 0 && args[k + 1]?.text;
    if (line) yield* aims(line, vars, depth + 1);
    // pgrep x | xargs -I{} sh -c 'kill {}'
    if (line && xargs && upstream.length && KILL_HINT.test(line)) yield* found(piped(upstream, vars), false, sudo);
    // ps ax | awk '/x/ {print "kill " $1}' | sh: what it runs is only there once it runs.
    if (!args.length && upstream.some(seg => seg.some(w => KILL_HINT.test(w.text)))) yield { verb: 'kill', sudo, unseen: true };
  }
  else if (/^g?awk$/.test(name) && args.some(w => /\bsystem\s*\(/.test(w.text) && KILL_HINT.test(w.text))) yield { verb: 'kill', sudo, unseen: true };
  else if (/^(npx|bunx|pnpx)$/.test(name) && args.some(w => w.text === 'kill-port')) {
    const ports = ints(plain(args, vars).filter(Boolean).join(' '));
    if (ports.length) yield { verb: 'kill-port', sudo, pids: ints(read('lsof', ['-nPt', ...ports.flatMap(n => ['-i', `:${n}`])])) };
  }
  else if (name === 'eval') yield* aims(args.map(w => w.text).join(' '), vars, depth + 1);
  else if (name === 'trap' && args[0]) yield* aims(args[0].text, vars, depth + 1);
  // A job for this computer. One sent to another is looked at there (src/commands.mjs run).
  else if (name === 'dibs' && args[0]?.text === 'run') {
    const k = args.findIndex(w => w.text === '--');
    if (k > 0 && depth < NESTED && !args.slice(0, k).some(w => /^--on(=|$)/.test(w.text))) yield* one(args.slice(k + 1), vars, [], fed, depth + 1);
  }
  else if (name === 'pkill') { const m = pkill(plain(args, vars)); if (m) yield { verb: name, sudo, ...m }; }
  else if (name === 'killall') { const m = killall(plain(args, vars)); if (m) yield { verb: name, sudo, ...m }; }
  else if (name === 'kill') yield* kill(args, vars, xargs && upstream.length ? { segs: upstream, group: args.some(w => w.text.startsWith('-{')) } : null, sudo);
}

function* kill(args, vars, fed, sudo) {
  const t = [...args];
  let sig = null;
  if (/^(-l|-L|--list)$/.test(t[0]?.text || '')) return;
  if (/^(-s|-n|--signal)$/.test(t[0]?.text || '')) sig = t.splice(0, 2)[1]?.text;
  else if ((t.length > 1 || fed) && signalOf(t[0]?.text)) sig = signalOf(t.shift().text);
  if (t[0]?.text === '--') t.shift();
  if (/^(0|EXIT)$/.test(sig || '')) return;   // only asks whether they're there
  if (fed) yield* found(piped(fed.segs, vars), fed.group, sudo);
  for (const w of t) {
    const v = value(w.text, vars, w.opaque);
    if (v.search) yield* found(v, w.text.startsWith('-'), sudo);
    else if (!v.unseen && v.text.split(/\s+/).includes('-1')) yield { verb: 'kill', sudo, everything: true, pids: table().map(p => p.pid) };
  }
}
function* found(v, group, sudo) {
  if (!v.search) return;
  if (v.unseen) { yield { verb: 'kill', sudo, unseen: true }; return; }
  const n = new Set(ints(v.text));
  yield { verb: 'kill', sudo, looked: true, pids: group ? table().filter(p => n.has(p.pgid)).map(p => p.pid) : [...n] };
}

// What pkill matches: pgrep's own answer to the same words. Null: nothing by name.
function pkill(args) {
  // macOS takes a signal only as the first word, Linux anywhere.
  if (signalOf(args[0])) { if (signalOf(args[0]) === '0') return null; args = args.slice(1); }
  if (!MAC) args = args.filter((a, i) => !(a && (/^(-e|--echo)$/.test(a) || (a.length > 2 && signalOf(a)) || a.startsWith('--signal=') || a === '--signal' || args[i - 1] === '--signal')));
  if (near(args)) return null;
  if (args.includes(null)) return { unseen: true };
  const first = operandAt(args), late = MAC && first >= 0 ? args.slice(first + 1) : [];
  const text = asked(args);
  return { pids: text.split('\n').map(l => Number(/^\s*(\d+)/.exec(l)?.[1])).filter(Boolean), late: late.some(a => a.startsWith('-')) ? late : null };
}
// Where the pattern is: past the options and their values, as getopt reads them.
function operandAt(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') return i + 1 < args.length ? i + 1 : -1;
    if (!args[i].startsWith('-') || args[i] === '-') return i;
    const k = [...args[i].slice(1)].findIndex(c => 'FGPUdgstu'.includes(c));
    if (k >= 0 && k === args[i].length - 2) i++;
  }
  return -1;
}

// What killall matches, from the process table: its own dry run is -s on macOS and "send this signal" on Linux.
function killall(args) {
  const valued = MAC ? 'utc' : 'uyonsZ', o = {}, names = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === null) return { unseen: true };
    if (!a.startsWith('-') || a === '-') { names.push(a); if (MAC) { if (args.slice(i).includes(null)) return { unseen: true }; names.push(...args.slice(i + 1)); break; } continue; }
    if (a === '--') continue;
    if (signalOf(a) && !/^-[a-z]$/.test(a)) { if (signalOf(a) === '0') return null; continue; }
    if (a[1] === '-') { o[a.slice(2)] = true; continue; }
    if (valued.includes(a[1])) o[a[1]] = a.slice(2) || args[++i]; else for (const c of a.slice(1)) o[c] = true;
  }
  if (o.l || o.list || (MAC ? o.s : o.s === '0')) return null;
  if (Object.values(o).includes(null) || o.t) return { unseen: true };
  const uid = o.u && (/^\d+$/.test(o.u) ? Number(o.u) : o.u === os.userInfo().username ? process.getuid() : null);
  if (o.u && uid === null) return { unseen: true };
  if (MAC && o.c) names.push(o.c);
  if (!names.length && !o.u) return null;
  let hit;
  try {
    const re = (MAC ? o.m : o.r || o.regexp) && names.map(n => new RegExp(n));
    // The system keeps 15 characters of a program's name.
    hit = p => !names.length || (re ? re.some(r => r.test(base(p.comm)) || r.test(called(p))) : names.some(n => [p.comm, base(p.comm), called(p)].includes(n) || (n.length > 15 && base(p.comm).slice(0, 15) === n.slice(0, 15))));
  } catch { return { unseen: true }; }
  return { pids: table().filter(p => (!o.u || p.uid === uid) && hit(p)).map(p => p.pid) };
}

// ----- whose they are -----

let rows = null;
function table() {
  return (rows ??= read('ps', ['-axo', 'pid=,ppid=,pgid=,uid=,comm=']).split('\n').map(l => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean)
    .map(m => ({ pid: +m[1], ppid: +m[2], pgid: +m[3], uid: +m[4], comm: m[5].trim() })));
}
// The program a process runs. Linux gives the name of its main thread, which for Node is node-MainThread.
const called = p => { if (!MAC && p) try { return base(fs.readlinkSync(`/proc/${p.pid}/exe`)).replace(/ \(deleted\)$/, ''); } catch {} return base(p?.comm || '?'); };
const agent = p => !!p && (AGENTS.test(base(p.comm)) || AGENTS.test(called(p)));
const parents = () => new Map(table().map(p => [p.pid, p]));
// The hook's parent and everything above it: the session, the app it runs in.
function line() {
  const by = parents(), out = [];
  for (let p = by.get(callerPid()); p && out.length < 40 && !out.includes(p.pid); p = by.get(p.ppid)) out.push(p.pid);
  return out;
}

// Which of these this session started: under its own process, a dibs job it asked for, or a stray whose parent is
// gone but whose environment still names the session (macOS shows that for node and Python, not for sh or sleep).
function mine(pids, sid) {
  const by = parents(), up = line(), files = sessionFiles();
  const root = up.find(p => files.some(f => f.pid === p) || agent(by.get(p))) ?? callerPid();
  const jobs = new Set([root]);
  try {
    const s = JSON.parse(fs.readFileSync(path.join(HOME, 'state.json'), 'utf8'));
    for (const l of [...s.leases, ...s.queue]) if ((sid && l.sessionId === sid) || l.spid === root) for (const p of [l.pid, l.pgid, l.shell]) if (p) jobs.add(p);
  } catch {}
  const under = pid => { for (let p = by.get(pid), n = 0; p && pid !== root && n < 40; p = by.get(p.ppid), n++) if (jobs.has(p.pid) || jobs.has(p.pgid)) return true; return false; };
  const own = new Set(pids.filter(p => !up.includes(p) && under(p)));
  const rest = pids.filter(p => !own.has(p) && !up.includes(p) && !agent(by.get(p)));
  const marks = [['CLAUDE_CODE_SESSION_ID', sid], ...['T3CODE_THREAD_ID', 'CODEX_THREAD_ID'].map(k => [k, process.env[k]])].filter(([, v]) => v).map(([k, v]) => `${k}=${v}`);
  if (rest.length && rest.length <= MARKED && marks.length) for (const [pid, env] of environments(rest)) if (marks.some(m => env.includes(m))) own.add(pid);
  return own;
}
function environments(pids) {
  if (!MAC) return pids.map(p => { try { return [p, fs.readFileSync(`/proc/${p}/environ`, 'utf8')]; } catch { return [p, '']; } });
  return read('ps', ['-Eww', '-o', 'pid=,command=', '-p', pids.join(',')]).split('\n').map(l => /^\s*(\d+)\s(.*)$/.exec(l)).filter(Boolean).map(m => [+m[1], m[2]]);
}

const some = (list, n) => (list.length > n ? `${list.slice(0, n).join(', ')} and ${list.length - n} more` : list.join(', '));
const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
// Who the others are: agents by name, dibs jobs by what they said they do, the rest by program. Never a command
// line, which can hold a password.
function whose(pids) {
  const by = parents(), files = sessionFiles(), left = new Set(pids), out = [];
  const agents = pids.filter(p => files.some(f => f.pid === p) || /^claude$|^codex$/i.test(called(by.get(p))));
  for (const p of agents) left.delete(p);
  if (agents.length) { const n = agents.map(p => files.find(f => f.pid === p)?.name).filter(Boolean).map(x => `"${x}"`); out.push(`${many(agents.length, 'agent', 'agents')}${n.length ? ` (${some(n, NAMED)})` : ''}`); }
  try {
    const s = JSON.parse(fs.readFileSync(path.join(HOME, 'state.json'), 'utf8')), jobs = [];
    for (const l of [...s.leases, ...s.queue]) {
      const its = [...left].filter(p => { for (let q = by.get(p), n = 0; q && n < 40; q = by.get(q.ppid), n++) if ([l.pid, l.pgid].includes(q.pid) || (l.pgid && q.pgid === l.pgid)) return true; return false; });
      if (its.length) { its.forEach(p => left.delete(p)); jobs.push(`"${String(l.purpose || l.cmd || l.who).slice(0, 60)}"`); }
    }
    if (jobs.length) out.push(`${many(jobs.length, 'job', 'jobs')} in dibs (${some(jobs, NAMED)})`);
  } catch {}
  const kinds = new Map();
  for (const p of left) { const n = called(by.get(p)); kinds.set(n, [...(kinds.get(n) || []), p]); }
  const rest = [...kinds].sort((a, b) => b[1].length - a[1].length).map(([n, l]) => (l.length === 1 ? `${n} (${l[0]})` : `${l.length} ${n}`));
  if (rest.length) out.push(some(rest, NAMED + 1));
  return out.join('; ');
}

const LOOK = 'Look first, with the same words and no kill (pgrep -fl <pattern>), then end your own by number: kill <number>.';
// Why a command is turned away, or null. sid: the session asking. own: false for a job another computer sent,
// which has nothing here but itself.
export function refusal(cmd, o = {}) {
  deadline = Date.now() + WAIT;
  try { return judge(cmd, o); } catch (e) {
    if (e instanceof Slow) return `this computer is too busy for dibs to see in time which processes this would end, and a wrong one ends other agents' work. Nothing was ended.\nTry it again, or end your own by number: kill <number>.`;
    throw e;
  }
}
function judge(cmd, { sid = null, own = true }) {
  if (process.platform === 'win32') return null;
  rows = null;
  const me = process.getuid();
  for (const a of aims(cmd, new Map())) {
    if (a.unseen) return `dibs can't tell which processes this ${a.verb} would end, and a wrong one ends other agents' work. Nothing was ended.\n${LOOK}`;
    const by = parents();
    // Another user's, and the system's, aren't this command's to end without sudo.
    const pids = [...new Set(a.pids)].filter(p => p > 1 && by.has(p) && (a.sudo || by.get(p).uid === me));
    if (!pids.length) continue;
    // A job's own waiting line has the command's words in it, so it matches itself.
    const ours = own ? mine(pids, sid) : new Set(pids.filter(p => by.get(p).pgid === by.get(process.pid)?.pgid));
    const others = pids.filter(p => !ours.has(p));
    if (!others.length) continue;
    const yours = !own ? [] : [...ours].filter(p => !ours.has(by.get(p).ppid));
    const all = many(own ? pids.length : others.length, 'process', 'processes');
    return `this ${a.verb} would end ${own && ours.size ? `${all}, and your session started only ${ours.size} of them. The others: ` : `${all} ${own ? 'your session' : 'this job'} didn't start: `}${whose(others)}. Nothing was ended.\n`
      + (a.late ? `On macOS every word after the pattern is another pattern, so ${some(a.late.map(x => `"${x}"`), 4)} each matched on their own. Options go before the pattern.\n` : '')
      + (yours.length && yours.length <= LISTED ? `Yours: ${yours.map(p => `${called(by.get(p))} (${p})`).join(', ')}. End the one you meant by its number: kill <number>.` : 'End only what you started, by its number: kill <number>. To see what a pattern matches, with nothing ended: pgrep -fl <pattern>');
  }
  return null;
}

export function gate(input) {
  const why = refusal(input?.tool_input?.command, { sid: input?.session_id });
  return why && { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `dibs guard: ${why}` } };
}
