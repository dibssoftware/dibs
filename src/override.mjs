// Overrides: "this one matters more" (boost), "not now" (pause, resume),
// "stop that" (stop) and "this agent never gets above low" (cap). The person
// runs them, and so may any agent, on any job. Each one names who did it
// (src/owner.mjs actor), on the job for the board and in the event log, so
// the person can see which agent did what.
//
// What was changed is kept on the waiter or lease itself, so the board
// can say so and cap off can undo it:
//   owner       { act: 'boost' | 'cap', prio, at, by?, reason? }: by is the
//               agent that did it (none: the person)
//   askedPrio   the priority the agent asked for, before the owner changed it
//   ownerStop   when it was stopped; its dibs process says so and exits
//   stopBy      the agent that stopped it (none: the person)
//   s.caps      { <agent>: { prio, at, by? } }
// An owner pause is an { owner, by? } entry in lease.pauses (src/preempt.mjs),
// so it ends with the lease like any other pause.
import { spawnSync } from 'node:child_process';
import { resCfg } from './config.mjs';
import { tag, makeAlive, identity, isMine } from './proc.mjs';
import { descendants, processes, pidsIn, stopTree, lower, raise, OS } from './platform.mjs';
import { withState, history } from './state.mjs';
import { ownerPause, pauseLabel } from './preempt.mjs';
import { PRIORITIES, BACKGROUND, NEEDS_REASON, priority, byRank, roomFor } from './schedule.mjs';
import { actor } from './owner.mjs';
import { event, readEvents } from './events.mjs';
import { die, now, say, sleepSync, unpolled, dur, clock } from './util.mjs';
import { takeAgent, callKey } from './files.mjs';
import { quoted } from './style.mjs';
import { described } from './declare.mjs';
import { notify } from './talk.mjs';

const rankOf = p => PRIORITIES.indexOf(p || 'normal');
const USAGE = {
  boost: 'dibs boost <id or agent> <urgent|high|normal|low|idle> [-m "why"]',
  pause: 'dibs pause <id> [--force] [-m "why"]',
  resume: 'dibs resume <id> [-m "why"]',
  stop: 'dibs stop [<id> ...|<words>|mine] [-m "why"]',
  cap: 'dibs cap <agent> <urgent|high|normal|low|idle|off>',
};
const IDS = 'Ids are the #numbers on the board (dibs), or "id" in dibs --json.';

// History's event log gets one "override" event per change, naming who made
// it: by is the agent's session name, or 'the person'.
const recordAll = (act, changes, who, reason = '') => {
  for (const c of changes) event({ kind: 'override', act, ...c, by: who.name, byAgent: who.agent, ...(who.via && { via: who.via }), ...(reason && { reason }) });
};
// What goes on the job: the agent's name, the person's paired browser, or nothing for the person here.
const byOf = who => (who.agent || who.via ? { by: who.name } : {});

// --owner <session> was once needed on another agent's job. It guarded nothing (any agent
// could pass what dibs printed), so it's gone (2026-11-29); old callers still pass it, and
// it's taken and ignored.
function argsOf(verb, args, flags = []) {
  const o = args.indexOf('--owner');
  if (o >= 0) args = [...args.slice(0, o), ...args.slice(args[o + 1] && !args[o + 1].startsWith('-') ? o + 2 : o + 1)];
  const m = args.findIndex(a => a === '-m' || a === '--msg');
  let reason = '';
  if (m >= 0) {
    if (args[m + 1] == null) die(`-m needs a reason everyone can see: -m "why". Use: ${USAGE[verb]}`);
    reason = args[m + 1].trim();
    args = [...args.slice(0, m), ...args.slice(m + 2)];
  }
  const bad = args.find(a => a.startsWith('-') && !flags.includes(a));
  if (bad) die(`unknown flag ${bad}. Use: ${USAGE[verb]}`);
  return { words: args.filter(a => !a.startsWith('-')), flags: new Set(args.filter(a => flags.includes(a))), reason };
}

function prioArg(verb, p) {
  const prio = priority(p);
  if (!PRIORITIES.includes(prio)) die(`priority is one of ${PRIORITIES.join(', ')} (or 1-5). Use: ${USAGE[verb]}`);
  return prio;
}

const byName = name => x => x.agent === name || x.who === name;

// Whose a job is, as the board names it: its session, then /agent for a subagent's.
export const ownerOf = x => `${x.agent || x.who}${x.label ? `/${x.label}` : ''}`;
// The calling agent: its session, and the subagent the guard hook saw make this
// call (src/files.mjs takeAgent), so siblings in one session aren't each other.
function caller(verb) {
  const a = takeAgent(verb, [], callKey(verb));
  return { ...identity({ as: a?.agentType || undefined }), agentId: a?.agentId || null };
}
// Its own: the same session, and the same subagent when either side was stamped
// (else the same label). For what dibs stop's words and mine pick from, and
// whose agent to tell. Nothing is refused for being someone else's: an id typed
// from memory can be (on 2026-10-19 an agent boosted #10167 and only learned
// whose it was afterwards), so every answer names whose job it is first, the
// history keeps who did it, and a stopped job's agent is told.
const own = (x, me) => isMine(x, me) && (x.agentId || me.agentId ? x.agentId === me.agentId : (x.label || '') === (me.label || ''));
// The first line names whose job it is, before anything else is said about it.
const naming = (verbing, x) => `${verbing} #${x.id}: ${ownerOf(x)} ${x.res.join(',')}${x.purpose ? ` '${x.purpose}'` : ''}`;
const what = (s, x) => (s.queue.includes(x) ? 'wait' : x.kind === 'hold' ? 'hold' : 'run');
const brief = (s, x) => ({ id: x.id, res: x.res, who: tag(x), kind: what(s, x) });
const out = line => console.log(line);

// The run's own process group is still the one dibs started, not a reused number.
const ours = l => !!l.pgid && (!l.pgstart || makeAlive([l.pgid])(l.pgid, l.pgstart));
// Every group a run's tree is spread over, when it's still ours.
const groupsOf = l => (ours(l) ? new Set([l.pgid, ...(l.groups || []), ...(l.stopped || []), ...descendants(l.pgid)]) : new Set());

// Set a waiter's or lease's priority on the owner's say. Back at what the agent
// asked for, nothing is left marked.
function setPrio(x, prio, act, who, reason = '') {
  delete x.agentBoost;   // 0.0.91-0.0.109's own-job boost, replaced by this
  x.askedPrio ??= x.prio || 'normal';
  x.prio = prio;
  if (prio === x.askedPrio && act === 'boost') { delete x.owner; delete x.askedPrio; }
  else x.owner = { act, prio, at: now(), ...byOf(who), ...(reason && { reason }) };
}

// A run's background QoS follows its priority: low and idle on the efficiency
// cores, the rest off them. `from` is its priority before the change (runs
// started by an older dibs don't record their QoS). Returns the pids to move,
// found under the lock; they're moved after it, since a big tree takes a while.
// After a boost moves a job, the whole group is moved again this many times, CATCH_GAP ms
// apart: for children forked meanwhile, and a move lost to a fork in progress.
const CATCH_UP = 3, CATCH_GAP = 100;
function requeue(l, from) {
  if (l.kind !== 'run' || !l.pgid || OS === 'windows') return null;
  const bg = BACKGROUND.has(l.prio);
  if ((l.background ?? BACKGROUND.has(from)) === bg) return null;
  l.background = bg;
  const groups = groupsOf(l);
  return { bg, groups: [...groups], pids: processes().filter(p => groups.has(p.pgid)).map(p => p.pid) };
}

// dibs boost <id or agent> <prio>: change a waiter's or running lease's
// priority. A waiter is re-ranked; a run's preemption (src/preempt.mjs pauses
// only low and idle runs) and background QoS follow the new priority.
export function boost(args) {
  const who = actor();
  const parsed = argsOf('boost', args);
  let { words: [target, p] } = parsed;
  const { reason } = parsed;
  // The priority before the id (dibs boost high 17727) reads the same.
  if (target && p && !/^\d+$/.test(target) && PRIORITIES.includes(target) && /^\d+$/.test(p)) [target, p] = [p, target];
  if (!target) die(`boost which job? Use: ${USAGE.boost}. ${IDS}`);
  // A boost with a reason and no priority means move it up (2026-11-03: dibs boost 17727 --owner x -m "..." was a usage error).
  if (!p && reason) say(`no priority given, so #${target} goes to high`);
  else if (!p) die(`boost ${target} to what? Name a priority: dibs boost ${target} high -m "why" (or ${PRIORITIES.join(', ')}). Nothing changed.`);
  const prio = prioArg('boost', p || 'high');
  // Everyone sees an agent's high or urgent, and why, as they do on dibs run -p.
  if (who.agent && NEEDS_REASON.has(prio) && !reason) die(`${prio} needs a reason everyone can see: dibs boost ${target} ${prio} -m "why". Nothing changed.`);
  const hist = history();
  const r = withState(s => {
    const items = /^\d+$/.test(target) ? [...s.leases, ...s.queue].filter(x => String(x.id) === target) : [...s.leases, ...s.queue].filter(byName(target));
    const changes = [];
    for (const x of items) {
      const from = x.prio || 'normal';
      if (from === prio) { changes.push({ ...brief(s, x), x: { ...x }, from, same: true }); continue; }
      setPrio(x, prio, 'boost', who, reason);
      changes.push({ ...brief(s, x), x: { ...x }, from, prio, qos: s.leases.includes(x) ? requeue(x, from) : null });
    }
    const order = s.queue.filter(q => q.pid).sort(byRank(hist));
    for (const c of changes) if (c.kind === 'wait') c.place = order.findIndex(q => q.id === c.id) + 1;
    return changes;
  });
  if (!r.length) die(`nothing matched ${target}: no lease or waiter with that id or agent name. ${IDS}`, 1);
  for (const c of r) {
    out(naming('boosting', c.x));
    const head = `#${c.id} ${c.who}'s ${c.res.join(',')} ${c.kind}`;
    if (c.same) { out(`${head}: already ${c.prio || c.from}`); continue; }
    let line = `${head}: ${c.from} -> ${c.prio}`;
    if (c.place) line += `, now #${c.place} in the queue`;
    if (c.qos) {
      // One that exited meanwhile has nothing left to move, a zombie its parent hasn't reaped included.
      // Where ps can't run, the move counts as failed.
      const gone = pid => { const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }); return r.stdout != null && !/^[^Z]/.test(r.stdout.trim()); };
      const move = pid => (c.qos.bg ? lower(pid) : raise(pid)) || gone(pid);
      // Whether each process was moved, the last time it was tried.
      const done = new Map(c.qos.pids.map(pid => [pid, move(pid)]));
      // A child forked between reading the process table and moving its parent kept the old
      // priority, and at background priority on a busy machine even a sleep 0.05 can last
      // seconds. And a move that lands while its process forks can be lost: on 2026-11-03,
      // under a full suite, a raised loop shell still read background priority 10 s later.
      // So the whole group is moved again a few times, a moment apart (a move is idempotent).
      for (let i = 0; i < CATCH_UP; i++) {
        sleepSync(CATCH_GAP);
        for (const pid of pidsIn(c.qos.groups)) done.set(pid, move(pid));
      }
      const tried = done, moved = [...done.values()].filter(Boolean).length;
      line += c.qos.bg ? ', moved to background priority (efficiency cores)' : ', moved off background priority';
      if (moved < tried.size) line += ` (${tried.size - moved} of its ${tried.size} processes couldn't be moved${OS === 'linux' && !c.qos.bg ? ': Linux lets only root raise a priority' : ''})`;
    }
    if (c.kind === 'run' && BACKGROUND.has(c.prio)) line += '; urgent and high work may now pause it';
    out(line);
  }
  recordAll('boost', r.filter(c => !c.same).map(({ id, res, who, prio, from }) => ({ id, res, who, prio, from })), who, reason);
}

// Priority inversion: a low or idle run is at background QoS, which macOS starves while
// normal work fills every core (a 0.08 s loop took 13.6 s at load 35, 2026-11-03). One
// holding a full slot that a normal-or-higher waiter wants makes that waiter wait on the
// starving, so it's lifted to normal QoS while such a waiter is in line, and dropped back
// once none is. Under the state lock: marks the leases and returns the moves, made after it.
export function inversions(s, cfg) {
  const moves = [];
  for (const l of s.leases) {
    if (l.kind !== 'run' || !l.pgid || !(l.background ?? BACKGROUND.has(l.prio))) continue;
    const stuck = s.queue.find(q => q.pid && !BACKGROUND.has(q.prio || 'normal') && q.res.some(r => l.res.includes(r) && roomFor(s, q, r, cfg).open <= 0));
    if (stuck && !l.lifted) { l.lifted = stuck.id; moves.push({ id: l.id, res: l.res, who: l.who, pgid: l.pgid, pgstart: l.pgstart, groups: l.groups, bg: false, for: stuck.id }); }
    // Paused, it stays up until it resumes: lowered now, a stop that hasn't landed yet waits on a core
    // it may not get for 45 s (preempt.test, 2026-11-26). The resume lowers it (src/preempt.mjs sync).
    else if (!stuck && l.lifted && l.pausedAt) { l.raisedToStop = true; delete l.lifted; }
    else if (!stuck && l.lifted) { moves.push({ id: l.id, res: l.res, who: l.who, pgid: l.pgid, pgstart: l.pgstart, groups: l.groups, bg: true, for: l.lifted }); delete l.lifted; }
  }
  return moves;
}
// Make the moves inversions() decided, after the lock, with boost's catch-up rounds.
export function lift(moves) {
  for (const m of moves) {
    const groups = [...groupsOf(m)];
    const move = pid => (m.bg ? lower(pid) : raise(pid));
    // Windows keeps the change it's given and has no groups, only pids: once is enough. The rounds are for
    // macOS, and each read the whole process table, seconds there: a test with two low jobs took 54 s with
    // them and 26 without (CI, 2026-12-27).
    if (OS === 'windows') groups.forEach(move);
    else for (let i = 0; i <= CATCH_UP; i++) {
      if (i) sleepSync(CATCH_GAP);
      for (const pid of pidsIn(groups)) move(pid);
    }
    event({ kind: 'override', act: m.bg ? 'unlift' : 'lift', id: m.id, res: m.res, who: m.who, for: m.for,
            why: m.bg ? `dropped #${m.id} back to background priority: nobody is stuck behind it now` : `lifted #${m.id} so #${m.for} isn't stuck behind it` });
  }
}

// Why the owner can't pause this lease, or null. Resources marked pausable:
// false (sim, xcode-build and deploy by default) stay unpaused unless --force:
// a frozen deploy, simulator or build can time out against the services it
// talks to and fail in ways a clean stop wouldn't.
function unpausable(l, cfg, force) {
  if (OS === 'windows') return `Windows can't pause a process tree (it has no SIGSTOP). dibs stop ${l.id} ends it instead.`;
  if (l.kind === 'hold') return `#${l.id} is a hold: its process is the agent's own session, and pausing that would freeze the agent. dibs stop ${l.id} releases the hold instead.`;
  if (!l.pgid) return `#${l.id} hasn't started its command yet. Try again in a moment.`;
  const fixed = l.res.filter(r => resCfg(cfg, r).pausable !== true);
  if (fixed.length && !force)
    return `${fixed.join(', ')} is marked pausable: false: a deploy, simulator or build frozen midway can time out against the services it talks to`
      + ` and fail in ways a clean stop wouldn't. Nothing changed. dibs pause ${l.id} --force freezes it anyway; dibs stop ${l.id} ends it.`;
  return null;
}

function leaseArg(verb, args, flags) {
  const a = argsOf(verb, args, flags);
  if (a.words.length !== 1 || !/^\d+$/.test(a.words[0])) die(`Use: ${USAGE[verb]}. ${IDS}`);
  return { id: a.words[0], flags: a.flags, reason: a.reason };
}
const missing = (s, id) => `no lease #${id}${s.queue.some(q => String(q.id) === id) ? ' (it\'s waiting, not running)' : ''}. ${IDS}`;

// dibs pause <id> [--force]: stop a run's tree where it stands. It keeps its
// lease and its slot until dibs resume, or until it ends.
export function pause(args, cfg) {
  const who = actor();
  const { id, flags, reason } = leaseArg('pause', args, ['--force']);
  const r = withState(s => {
    const l = s.leases.find(x => String(x.id) === id);
    if (!l) return { err: s.queue.some(q => String(q.id) === id) ? `#${id} is waiting, not running: there's nothing to pause yet. To hold it back, lower it: dibs boost ${id} idle` : missing(s, id), code: 1 };
    out(naming('pausing', l));
    const why = unpausable(l, cfg, flags.has('--force'));
    if (why) return { err: why, code: 2 };
    if (l.pauses?.some(p => p.owner)) return { same: brief(s, l) };
    ownerPause(l, true, now(), who.agent || who.via ? who.name : null, reason);
    return { done: brief(s, l) };
  });
  if (r.err) die(r.err, r.code);
  const c = r.done || r.same;
  if (r.same) return out(`#${id} ${c.who}'s ${c.res.join(',')} run is already paused by you. dibs resume ${id} continues it.`);
  out(`paused #${id} ${c.who}'s ${c.res.join(',')} run. It keeps its lease and its slot; dibs resume ${id} continues it.`);
  recordAll('pause', [{ id: c.id, res: c.res, who: c.who }], who, reason);
}

// dibs resume <id>: undo the owner's pause. Pauses dibs made itself (for an
// urgent job, for memory) stay until their reason ends.
export function resume(args) {
  const who = actor();
  const { id, reason } = leaseArg('resume', args);
  const r = withState(s => {
    const l = s.leases.find(x => String(x.id) === id);
    if (!l) return { err: missing(s, id) };
    out(naming('resuming', l));
    if (!l.pauses?.some(p => p.owner))
      return { err: `#${id} isn't paused by you${l.pausedAt ? ` (it's ${pauseLabel(l)}, which dibs undoes by itself)` : ''}. Nothing changed.` };
    ownerPause(l, false);
    if (reason) l.resumeReason = reason; else delete l.resumeReason;
    return { done: brief(s, l), still: l.pausedAt ? pauseLabel(l) : null };
  });
  if (r.err) die(r.err, r.code || 1);
  const c = r.done;
  out(r.still ? `took your pause off #${id} ${c.who}'s ${c.res.join(',')} run, but it stays ${r.still} until that ends.`
    : `resumed #${id} ${c.who}'s ${c.res.join(',')} run.`);
  recordAll('resume', [{ id: c.id, res: c.res, who: c.who }], who, reason);
}

// dibs stop: the kill switch, for the person and every agent alike. A run's
// tree is killed as a crash would kill it, and its dibs process says who
// stopped it and gives the lease back. A waiter's dibs process leaves the line
// and exits. A hold is released. Anyone's job: the first line names whose it
// is, the history keeps who stopped it, and its agent is told (src/talk.mjs notify).
//   dibs stop                 your running and waiting jobs, with their numbers
//   dibs stop 42 [43 ...]     those jobs, anyone's
//   dibs stop login tests     your job whose -m or command has those words
//   dibs stop mine            every job of yours (--all-mine says the same)
// Words match only your own jobs (a session's main agent: its subagents' too):
// words are vaguer than a number, and a phrase that happens to fit another
// agent's job shouldn't end it. A number is said on purpose.
export function stop(args) {
  const who = actor();
  const me = caller('stop');
  const { words, reason, flags } = argsOf('stop', args, ['--all-mine']);
  const all = flags.has('--all-mine') || (words.length === 1 && words[0] === 'mine');
  const ids = words.length && words.every(w => /^#?\d+$/.test(w)) ? words.map(w => w.replace(/^#/, '')) : null;
  // An agent's own jobs, its subagents' included when it's the session's main agent; the person's,
  // by name. A bare dibs stop from the person lists every job: any of them is theirs to stop.
  const mineOf = s => liveOf(s).filter(x => (who.agent ? yours(x, me) : isMine(x, me)));
  if (!words.length && !all) return listJobs(peekState(), who.agent ? mineOf : liveOf, who);
  const r = withState(s => {
    let targets;
    if (ids) targets = ids.map(id => jobsOf(s).find(y => String(y.id) === id) || { missing: id });
    else if (all) targets = mineOf(s);
    else {
      const want = words.join(' ').toLowerCase();
      targets = mineOf(s).filter(x => `${x.purpose || ''}\n${x.cmd || ''}`.toLowerCase().includes(want));
      if (targets.length > 1) return { many: targets.map(x => ({ ...brief(s, x), x: { ...x } })), want };
      if (!targets.length) return { none: want, theirs: liveOf(s).filter(x => `${x.purpose || ''}\n${x.cmd || ''}`.toLowerCase().includes(want)).map(x => ({ ...brief(s, x), x: { ...x } })) };
    }
    return { done: targets.map(x => (x.missing ? x : stopOne(s, x, who, reason, !own(x, me)))) };
  });
  if (r.many) {
    out(`${r.many.length} of your jobs match "${r.want}". Say which by number:`);
    for (const c of r.many) out(jobLine(c));
    return die(`nothing stopped. dibs stop <number> stops one; dibs stop mine stops all of yours.`, 2);
  }
  if (r.none != null) {
    if (!r.theirs.length) return die(`none of your running or waiting jobs match "${r.none}". dibs stop with nothing after it lists yours.`, 1);
    out(`none of your jobs match "${r.none}", but other agents' do:`);
    for (const c of r.theirs) out(jobLine(c));
    return die(`nothing stopped: words only pick from your own jobs. To stop one of these, give its number: dibs stop ${r.theirs[0].id}`, 1);
  }
  if (all && !r.done.length) return out("you have no running or waiting jobs. Nothing to stop.");
  let missed = 0;
  for (const c of r.done) {
    if (c.missing) { missed++; console.error(`dibs: ${endedText(c.missing) || `no running or waiting job #${c.missing}, and none by that number in the history. dibs stop with nothing after it lists yours. ${IDS}`}`); continue; }
    out(naming('stopping', c.x));
    out(c.kind === 'hold' ? `released #${c.id} ${c.who}'s hold on ${c.res.join(',')}. A hold has no process to kill.${c.theirs ? ' Its agent is told.' : ''}`
      : c.kind === 'wait' ? `took #${c.id} ${c.who} out of line for ${c.res.join(',')}. Its command never started.${c.theirs ? ' Its agent is told.' : ''}`
      : `stopped #${c.id} ${c.who}'s ${c.res.join(',')} run and killed its processes. Its dibs tells the agent it was stopped by ${who.agent || who.via ? who.name : 'the owner'}.`);
    if (c.theirs) tellOwner(c, who, reason);
  }
  const done = r.done.filter(c => !c.missing);
  recordAll('stop', done.map(c => ({ id: c.id, res: c.res, who: c.who })), who, reason);
  if (missed) process.exitCode = 1;
}

// Every job a number can name, and the running and waiting ones (a kept place has nobody on it).
const jobsOf = s => [...s.leases, ...s.queue];
const liveOf = s => [...s.leases, ...s.queue.filter(q => q.pid)];
// A session's main agent owns its subagents' jobs too (a stamped subagent, or one --as names, owns its own).
// The guard stamps the main agent's calls 'main'; without the guard, none.
const yours = (x, me) => own(x, me) || (isMine(x, me) && (!me.agentId || me.agentId === 'main') && !me.label);

// A number that names no job now: how and when it ended, from the history, or null.
const ENDS = new Set(['end', 'left', 'timeout', 'requeue']);
function endedText(id) {
  const n = Number(id), t = now();
  const evs = readEvents(t).filter(e => e.id === n);
  const e = evs.filter(x => ENDS.has(x.kind)).pop();
  if (!e) return null;
  const stopped = evs.find(x => x.kind === 'override' && x.act === 'stop');
  const how = e.kind === 'timeout' ? 'it gave up waiting (exit 75) and never ran'
    : e.kind === 'left' ? `it left the line (${e.why}) and never ran`
    : e.kind === 'requeue' ? 'it was stopped and put back in line under a new number (dibs stop lists yours)'
    : e.code == null ? 'it was stopped and put back in line under a new number (dibs stop lists yours)'
    : e.code === 0 ? 'it finished (exit 0)' : `it ended with exit ${e.code}`;
  const whose = `${e.who || 'someone'}'s${e.purpose ? ` "${e.purpose}"` : ''}`;
  return `#${id} (${whose}) already ended ${dur(t - e.at)} ago, at ${clock(e.at)}: ${how}${stopped ? `, after ${stopped.by} stopped it` : ''}. Nothing to stop.`;
}
const peekState = () => withState(s => ({ leases: s.leases.map(l => ({ ...l })), queue: s.queue.map(q => ({ ...q })) }));
const jobLine = c => `  #${c.id}  ${c.kind === 'wait' ? 'waiting' : c.kind === 'hold' ? 'holding' : 'running'}  ${c.res.join(',')}  ${c.who}  "${described(c.x)}"${c.x.cmd ? `  (${c.x.cmd.slice(0, 60)})` : ''}`;

// Bare dibs stop: what there is to stop, so nobody digs a number out of the board's JSON.
function listJobs(s, mineOf, who) {
  const mine = mineOf(s).map(x => ({ ...brief(s, x), x }));
  if (!mine.length) return out(`${who.agent ? 'You have' : 'There are'} no running or waiting jobs. Nothing to stop.`);
  out(`${who.agent ? 'Your' : 'Every'} running and waiting job${mine.length > 1 ? (who.agent ? 's' : '') : ''}:`);
  for (const c of mine) out(jobLine(c));
  const words = quoted([described(mine[0].x).split(/\s+/).slice(0, 3).join(' ')]);
  out(`Stop one: dibs stop ${mine[0].id}${who.agent ? `${mine.length > 1 ? '; all of yours: dibs stop mine' : ''}; or by its words: dibs stop ${words}` : ''}`);
}

// One job stopped under the lock. theirs: another agent's, whose agent is told after.
function stopOne(s, x, who, reason, theirs) {
  const c = { ...brief(s, x), x: { ...x }, theirs: theirs && (!!x.sessionId || !!x.who) };
  if (c.kind === 'hold') s.leases = s.leases.filter(l => l !== x);
  else if (c.kind === 'wait' && !x.pid) s.queue = s.queue.filter(q => q !== x);   // a kept place: nobody is waiting on it
  else {
    x.ownerStop = now();
    if (who.agent || who.via) x.stopBy = who.name;
    if (reason) x.stopReason = reason;
    if (c.kind === 'wait') {
      // Recorded apart from the place, so its waiter can say why once the place is gone. A place
      // its dibs is still deciding for stays until that dibs sees the stop (its waiter says so and
      // leaves; src/state.mjs reap takes it after STOP_GRACE); one nothing decides for goes now.
      // On 2026-11-04 "took #19783 out of line" left #19783 at the head of heavy, twice.
      (s.stopped ||= {})[x.id] = { at: x.ownerStop, by: x.stopBy, reason: x.stopReason };
      if (unpolled(x, now())) s.queue = s.queue.filter(q => q !== x);
    }
    // SIGKILL ends stopped processes too, so a paused run needs no SIGCONT first.
    // The lock is still held, so the run's own dibs can't remove the lease
    // (and its group number can't be handed out again) in between.
    if (c.kind === 'run') for (const g of groupsOf(x)) stopTree(g, 'SIGKILL');
  }
  return c;
}

// The stopped job's agent hears it beside its next tool call, even when the call that
// ran the job went to the background, and for a hold, which has no dibs of its own to say it.
function tellOwner(c, who, reason) {
  const x = c.x;
  const by = who.agent || who.via ? who.name : 'the person at this machine';
  const what = c.kind === 'hold' ? `released your hold #${x.id} on ${x.res.join(',')}` : c.kind === 'wait' ? `took your job #${x.id} out of line` : `stopped your job #${x.id} and killed its processes`;
  notify({ sessionId: x.sessionId, who: x.who, agentId: x.agentId }, `stop:#${x.id}`,
    `${by} ${what} ("${described(x)}") with dibs stop${reason ? `: "${reason}"` : ''}.${c.kind === 'hold' ? '' : ' It did not finish.'} Ask ${who.agent ? by : 'them'} before running it again.`);
}

// Lower a waiter to its agent's cap, or back up toward what it asked for when
// the cap rises. Returns [from, to] when it changed.
function capOne(q, prio, who) {
  const base = q.owner?.act === 'cap' ? q.askedPrio : q.prio || 'normal';
  const to = prio && rankOf(base) < rankOf(prio) ? prio : base;
  const from = q.prio || 'normal';
  if (to === from) return null;
  if (to === base) { q.prio = base; delete q.owner; delete q.askedPrio; } else setPrio(q, to, 'cap', who);
  return [from, to];
}

// At enqueue (src/acquire.mjs): a capped agent's new request waits at its cap.
export function capWaiter(s, q) {
  const c = s.caps?.[q.agent] || s.caps?.[q.who];
  if (c && rankOf(q.prio) < rankOf(c.prio)) setPrio(q, c.prio, 'cap', { agent: !!c.by, name: c.by });
}

// dibs cap <agent> <prio|off>: that agent's work never waits or runs above
// prio: its waiters now and every request it makes until off. Running jobs
// are left alone (dibs boost or dibs pause them).
export function cap(args) {
  const who = actor();
  const { words: [name, p] } = argsOf('cap', args);
  if (!name || !p) die(`Use: ${USAGE.cap}`);
  const prio = p === 'off' ? null : prioArg('cap', p);
  const r = withState(s => {
    const had = s.caps?.[name]?.prio || null;
    if (prio) (s.caps ||= {})[name] = { prio, at: now(), ...byOf(who) };
    else if (s.caps) { delete s.caps[name]; if (!Object.keys(s.caps).length) delete s.caps; }
    const changed = s.queue.filter(byName(name)).map(q => [q, capOne(q, prio, who)]).filter(([, d]) => d)
      .map(([q, [from, to]]) => ({ ...brief(s, q), from, prio: to }));
    return { had, changed };
  });
  out(prio ? `${name}'s work now waits and runs at ${prio} or below${r.had ? ` (was capped at ${r.had})` : ''}, until dibs cap ${name} off.`
    : r.had ? `took the ${r.had} cap off ${name}.` : `${name} had no cap. Nothing changed.`);
  for (const c of r.changed) out(`  #${c.id} ${c.who}'s ${c.res.join(',')} wait: ${c.from} -> ${c.prio}`);
  if (prio || r.had) recordAll('cap', [{ who: name, prio: prio || 'off', from: r.had }], who);
}

// What a board row says about the owner's hand in it: by owner (the person)
// or by the agent that did it, with its reason.
export function ownerLabel(x) {
  if (!x.owner) return '';
  const by = x.owner.by || 'owner';
  if (x.owner.act === 'cap') return `capped ${x.owner.prio} by ${by}`;
  return `${rankOf(x.owner.prio) < rankOf(x.askedPrio) ? 'boosted' : 'lowered'} by ${by}${x.owner.reason ? `: ${x.owner.reason}` : ''}`;
}
