// dibs doctor: every file dibs keeps its state in parses, and the state makes sense. What it
// can put right it does, under each file's lock, and the run goes on record (logChange) naming
// the agent or person who ran it. --check looks and changes nothing (exit 1 if anything needs it).
//
// A broken file is usually put right on its own: the next dibs call that takes its lock restores
// its last good copy (src/durable.mjs heal). This is for looking on purpose, after a crash or a
// disk that filled, and for the files nothing takes a lock for.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, paths } from './config.mjs';
import { withState, peek, pidsOf } from './state.mjs';
import { underLock, heldBy, sweepLock } from './lock.mjs';
import { heal, parsed, lastGood, jsonLines } from './durable.mjs';
import { makeAlive } from './proc.mjs';
import { logChange } from './owner.mjs';
import { now, die } from './util.mjs';

// Files changed only under a lock, and the lock (relative to the state folder).
const LOCKED = {
  'state.json': 'lock', 'messages.json': 'messages.lock', 'inbox.json': 'messages.lock', 'listeners.json': 'messages.lock',
  'later/jobs.json': 'later/jobs.lock',
  ...Object.fromEntries(['questions', 'decisions', 'agents', 'envs', 'handoffs', 'disposable', 'rules', 'reviews', 'spend', 'vault', 'web', 'relay']
    .map(n => [`${n}.json`, `${n}.lock`])),
};
// Files dibs rebuilds from scratch when they're missing: a broken one is moved aside.
const REBUILT = new Set(['alerts', 'hogs', 'nags', 'seen', 'primed', 'cpu', 'swap', 'machine', 'diskuse', 'listen-reminded', 'carry', 'recap', 'rearm', 'relay-status', 'notes', 'push']
  .map(n => `${n}.json`));
// How long a lock may wait for its holder before doctor moves on and says so.
const LOCK_WAIT = 15e3;

export function doctor(rest) {
  const check = rest.includes('--check');
  const bad = rest.find(a => a !== '--check');
  if (bad) die(`dibs doctor [--check]: unknown ${bad}`);
  const found = [], fixed = [];
  const say = (list, line) => list.push(line);

  for (const rel of jsonFiles()) {
    const file = path.join(HOME, rel);
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (parsed(raw)) continue;
    const good = lastGood(file);
    if (check) { say(found, `${rel} doesn't parse${good ? `; its copy from ${when(good.at)} can be put back` : ''}`); continue; }
    if (LOCKED[rel]) {
      const r = underLock(path.join(HOME, LOCKED[rel]), () => heal(file, { by: 'doctor' }), { wait: LOCK_WAIT });
      if (!r) say(found, `${rel} doesn't parse, and its lock stayed held for ${LOCK_WAIT / 1000}s: run dibs doctor again`);
      else if (r.out?.from) say(fixed, `${rel} didn't parse: put back its copy from ${when(r.out.from)}${r.out.kept ? ` (${r.out.kept})` : ''}; the broken file is kept at ${r.out.saved}`);
      else if (r.out) say(fixed, `${rel} didn't parse and had no earlier copy: it starts empty; the broken file is kept at ${r.out.saved}`);
    } else if (REBUILT.has(rel)) {
      const saved = `${file}.corrupt-${now()}`;
      try { fs.renameSync(file, saved); say(fixed, `${rel} didn't parse: moved aside to ${saved}; dibs rebuilds it`); }
      catch (e) { say(found, `${rel} doesn't parse, and moving it aside failed: ${e.message}`); }
    } else if (rel === 'config.json') {
      say(found, `config.json doesn't parse${good ? `: dibs runs on its copy from ${when(good.at)} until it's fixed` : ''}. Fix ${file}, or remove it to get the defaults back`);
    } else say(found, `${rel} doesn't parse, and dibs can't rebuild it: fix ${file} or move it aside`);
  }

  // A lock its holder died with is taken back by the next dibs that wants it; here, at once,
  // with whatever that writer left half made beside it.
  for (const rel of new Set(Object.values(LOCKED))) {
    const lock = path.join(HOME, rel), h = heldBy(lock);
    const files = Object.keys(LOCKED).filter(f => LOCKED[f] === rel).map(f => path.join(HOME, f));
    const left = leftovers(lock, files);
    if (check) {
      if (h?.pid && !alive(h.pid)) say(found, `${rel} is held by pid ${h.pid}, which has ended`);
      for (const n of left) say(found, `${n} was left by a writer that died`);
      continue;
    }
    if (h?.pid && !alive(h.pid) && underLock(lock, () => {}, { wait: LOCK_WAIT, files })) say(fixed, `${rel} was held by pid ${h.pid}, which had ended: taken back`);
    sweepLock(lock, files);
    for (const n of left) if (!fs.existsSync(path.join(path.dirname(lock), n))) say(fixed, `removed ${n}, left by a writer that died`);
  }

  stateCheck(check, found, fixed);
  const cut = cutLines();
  const kept = corruptCopies();

  if (fixed.length) logChange('doctor', { fixed });
  for (const l of fixed) console.log(`fixed: ${l}`);
  for (const l of found) console.log(`${check ? 'needs fixing' : 'still wrong'}: ${l}`);
  for (const l of cut) console.log(`note: ${l}`);
  if (kept.length) console.log(`note: kept from earlier repairs, remove once you've looked: ${kept.join(', ')}`);
  if (!fixed.length && !found.length) console.log(`every state file in ${HOME} parses, and no lease or waiter is left from a process that ended.`);
  if (found.length) process.exitCode = 1;
}

// Every .json file dibs may keep, relative to the state folder.
function jsonFiles() {
  const top = (() => { try { return fs.readdirSync(HOME).filter(n => n.endsWith('.json')); } catch { return []; } })();
  return [...new Set([...top, ...Object.keys(LOCKED).filter(f => fs.existsSync(path.join(HOME, f)))])].sort();
}

// Leases and waiters of processes that ended: dropped by the same reap every change runs. Ids
// handed out must stay above every id in use, or a new job would share one with a running one.
function stateCheck(check, found, fixed) {
  const s = peek();
  const alive = makeAlive(pidsOf(s));
  const t = now();
  const deadLease = l => l.kind === 'hold' ? !(t < l.expires) || (l.pid && !alive(l.pid, l.pstart)) : !alive(l.pid, l.pstart);
  const deadWaiter = q => q.pid && !alive(q.pid, q.pstart);
  const top = Math.max(0, ...[...s.leases, ...s.queue].map(x => x.id).filter(Number.isFinite));
  if (check) {
    for (const l of s.leases.filter(deadLease)) found.push(`lease #${l.id} (${l.who}, ${[].concat(l.res).join(',')}) belongs to a process that ended`);
    for (const q of s.queue.filter(deadWaiter)) found.push(`waiter #${q.id} (${q.who}, ${[].concat(q.res).join(',')}) belongs to a process that ended`);
    if (s.seq < top) found.push(`the next job number (${s.seq + 1}) is one already in use`);
    return;
  }
  const r = withState(st => {
    const raised = st.seq < top ? top : null;
    if (raised) st.seq = top;
    return { raised, leases: st.leases.map(l => l.id), queue: st.queue.map(q => q.id) };
  }, LOCK_WAIT);
  if (!r) return found.push(`the state lock stayed held for ${LOCK_WAIT / 1000}s, so the state wasn't checked: run dibs doctor again`);
  for (const l of s.leases) if (!r.leases.includes(l.id)) fixed.push(`dropped lease #${l.id} (${l.who}, ${[].concat(l.res).join(',')}): its process had ended`);
  for (const q of s.queue) if (!r.queue.includes(q.id)) fixed.push(`dropped waiter #${q.id} (${q.who}, ${[].concat(q.res).join(',')}): its process had ended`);
  if (r.raised) fixed.push(`job numbers start after #${r.raised} again, past every one in use`);
}

// Lines cut short in the logs: every reader skips them, so this is for knowing, not fixing.
function cutLines() {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(HOME).filter(n => n.endsWith('.jsonl')); } catch {}
  for (const n of names) {
    let text = '';
    try { text = fs.readFileSync(path.join(HOME, n), 'utf8'); } catch { continue; }
    const lines = text.split('\n').filter(l => l.trim()).length, good = jsonLines(text).length;
    if (good < lines) out.push(`${n} has ${lines - good} line${lines - good === 1 ? '' : 's'} cut short (a crash or a full disk mid-write); every reader skips ${lines - good === 1 ? 'it' : 'them'}`);
  }
  return out;
}

const corruptCopies = () => { try { return fs.readdirSync(HOME).filter(n => /\.corrupt-\d+$/.test(n)); } catch { return []; } };

// A dead writer's temporary files beside a lock: what sweepLock removes, named first to say what went.
function leftovers(lock, files) {
  const dir = path.dirname(lock), base = path.basename(lock);
  const names = new Set(files.map(f => path.basename(f)));
  let all = [];
  try { all = fs.readdirSync(dir); } catch { return []; }
  return all.filter(n => {
    const m = n.match(/^(.*?)(?:\.bak)?\.(\d+)(?:\.t\d+)?\.tmp$/) || n.match(/^(.*)\.(?:new|gone)\.(\d+)\./);
    return m && (names.has(m[1]) || m[1] === base) && !alive(Number(m[2]));
  });
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const when = at => new Date(at).toLocaleString();
