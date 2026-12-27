// dibs alerts: nothing goes wrong quietly. On 2026-11-02 the person learned
// from a screenshot of another agent that every deploy had waited 40 minutes
// behind one TestFlight ship, and that swap had held up every test run for
// half an hour; nothing had told them. Each alert here names its cause and the
// one thing that fixes it, shows once, stays until the cause is gone, and then
// says when it went. The board, the page and the Mac app all show the same
// list, the page in the person's words, made from each alert's facts (src/trouble.mjs); the app turns a new one into a notification, at most one per cause
// every 30 minutes.
//
// Eight causes:
//   wait      a job waiting far longer than usual, worst when a person waits on it
//   memory    memory pressure or swap holding new jobs back, with what to close
//   idle      a slot held by a job that has done nothing for a long time
//   slow      a job far off its own pace, or running several times its usual time (src/jobprogress.mjs)
//   ended     jobs that failed, were stopped, or were lost on another machine
//   dibs      dibs itself: a service down or restarting, a crash, the hook failing
//   disk      free disk under the floor
//   machine   what only the person can fix on the machine: cores that stopped taking
//             work, processes left running with their script gone (src/cool.mjs)
//
// alerts.json keeps the open ones, the resolved ones for a day, and what the
// scan needs between runs: how far into the event log and the hook's log it
// has read, recent waits per resource, and the services' start counts. The
// throttle watcher scans every SCAN_EVERY, so alerts keep up even when nobody
// looks; whatever shows the board scans too, every SCAN_EVERY without a
// watcher and every READER_EVERY with one.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, paths, machine } from './config.mjs';
import { verdict, keptFree } from './schedule.mjs';
import { stuckFor, minutes, andList, waitingText, slowText } from './plain.mjs';
import { slowness } from './jobprogress.mjs';
import { processesNow, memoryUse } from './platform.mjs';
import { treeOf } from './measure.mjs';
import { withState, history } from './state.mjs';
import { markIdle, tableFirst } from './acquire.mjs';
import { sessionFiles } from './proc.mjs';
import { EVENTS } from './events.mjs';
import { serviceHealth, logName } from './service.mjs';
import { hogHint } from './hogs.mjs';
import { useHint } from './diskuse.mjs';
import { reportHint } from './diskreport.mjs';
import { underLock, heldBy } from './lock.mjs';
import { writeWhole, parsed } from './durable.mjs';
import { now, bytes, clock, gb, die } from './util.mjs';
import { dim, red, amber, wrap } from './style.mjs';
import { described } from './declare.mjs';

export const FILE = path.join(HOME, 'alerts.json');
// The throttle watcher's notes on the machine (src/cool.mjs noteCpu).
export const CPU_FILE = path.join(HOME, 'cpu.json');
// Notes older than this are from a watcher that stopped: three of its passes.
const CPU_FRESH = 30e3;
const LOCK = path.join(HOME, 'alerts.lock');
const GUARD_LOG = path.join(HOME, 'guard.log');
const MIN = 6e4, HOUR = 36e5, DAY = 864e5;
// Stuck cores for this long, not a passing spike, before the person is told to restart.
const STUCK_AFTER = 5 * MIN;

// Reads are cheap but not free (a verdict per waiter, the tail of two logs);
// the app polls every 2 s, so a scan stands for this long.
const SCAN_EVERY = 15e3;
// While the throttle watcher runs it scans every SCAN_EVERY, and a board, the page or the app
// scan only when nobody has for this long. A scan reads launchd once per service and top for
// memory: on 2026-11-11 that made every fifteenth-second board 2 s instead of 0.8. With no
// watcher, they scan every SCAN_EVERY as before.
const READER_EVERY = 60e3;
// A liveness hint only (kill 0, no ps): a reused pid costs alerts up to a minute's lag.
const watching = () => { try { process.kill(Number(fs.readFileSync(path.join(HOME, 'cool.pid'), 'utf8')), 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// A wait is long past this, or past WAIT_TIMES its usual wait, whichever is later.
const WAIT_FLOOR = 10 * MIN;
const WAIT_TIMES = 3;
// Waits remembered per resource for "usual": enough for a median that one odd day doesn't move.
const WAITS_KEPT = 40;
// Memory holding jobs back must last this long before it's an alert: a build's peak passes in a minute or two.
const PRESSURE_AFTER = 10 * MIN;
// The machine-wide memory reading costs about half a second of top: once a minute at most, only while it matters.
const TOP_EVERY = MIN;
// A failure, a lost job or a crash stays a day unless it's resolved sooner.
const EVENT_KEEP = DAY;
// A restart or a hook failure counts as over once this long passes without another.
const CALM_AFTER = HOUR;
// launchctl costs a process per service: once a minute.
const SERVICES_EVERY = MIN;
// Resolved alerts the board and the app still show, so the person sees it went away.
export const RESOLVED_SHOWN = 2 * HOUR;
// The first read of the event log starts this far from its end, not at its start: the log runs to 20 MB.
const FIRST_READ = 2 * 1024 ** 2;
// The rules a waiter is held by when the machine's memory, not a turn or dibs's budget, is in the way.
const PRESSURE = new Set(['pressure', 'swap', 'swaproom', 'ram', 'oversize']);
// Bumped when what makes an alert changes, so an upgrade rebuilds the open ones instead of closing them.
const RULES = 3;
// The same command failing this many times in a row, with no pass between, is worth the person's attention.
const REPEATS = 3;
// Exit codes a stopped command dies with: Ctrl-C, SIGKILL, SIGTERM.
const STOPPED = new Set([130, 137, 143]);

// A time as the person reads it: the clock today, with the weekday within a
// week either way, with the date further off. "at 6:40 PM" from yesterday
// read as a time still to come.
export function stamp(at, t = now()) {
  const d = new Date(at);
  if (d.toDateString() === new Date(t).toDateString()) return clock(at);
  const day = Math.abs(t - at) < 6 * DAY ? d.toLocaleDateString([], { weekday: 'short' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${day} ${clock(at)}`;
}

const what = x => described(x).replace(/\s+/g, ' ').slice(0, 70);
// The same for the person (src/trouble.mjs): longer, and cut between two words.
const task = x => { const s = described(x).replace(/\s+/g, ' ').trim(); return s.length <= 120 ? s : `${s.slice(0, 118).replace(/\s+\S*$/, '')}...`; };
// A job as the person reads it: the agent, then its work in its own words. The number
// and the command to type go in run, for agents: the phone and the page show title, why
// and fix to the person, and on 2026-11-27 its Inbox read "alex-d5's #26745 (...)
// ... CPU budget: 2.6 of 10 cores in use, you need 9 ... dibs boost 26745 high".
const job = x => `${x.who}'s "${what(x)}"`;
const personWaits = q => q.prio === 'urgent' || q.prio === 'high' || typeof q.by === 'number';
const isDeploy = res => (res || []).some(r => r === 'deploy' || r.startsWith('deploy-') || r.startsWith('deploy:'));
// A failure the person cares about: a deploy, or a job they were waiting on.
// Held by the machine's memory: pressure or swap, or a job that fits dibs's budget but not what's really free.
const pressed = v => PRESSURE.has(v.rule) || (v.rule === 'memory' && (v.pressure || v.real));
const matters = x => isDeploy(x.res) || x.prio === 'urgent' || x.prio === 'high' || typeof x.due === 'number';

function load() {
  try { return { seen: {}, open: {}, resolved: [], dismissed: {}, waits: {}, ended: [], svc: {}, restarts: [], hook: [], ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; }
  catch { return { seen: {}, open: {}, resolved: [], dismissed: {}, waits: {}, ended: [], svc: {}, restarts: [], hook: [] }; }
}

function save(st) {
  writeWhole(FILE, JSON.stringify(st));
}

// One scan at a time. Whoever finds the lock taken shows what the file already
// says; a lock left by a process that died is taken over at once (src/lock.mjs).
function locked(fn) {
  return underLock(LOCK, () => fn(), { wait: 0 })?.out ?? null;
}

// The lines a log gained since the offset last read. A file shorter than the
// offset was rotated: read it from the start.
function tail(file, off, first = FIRST_READ) {
  let size = 0;
  try { size = fs.statSync(file).size; } catch { return { lines: [], off: 0 }; }
  let from = off == null ? Math.max(0, size - first) : off > size ? 0 : off;
  if (from === size) return { lines: [], off: size };
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    const text = buf.toString('utf8');
    // A line still being written stays for next time; a first read starting mid-line drops its first.
    const end = text.lastIndexOf('\n') + 1;
    let lines = text.slice(0, end).split('\n').filter(Boolean);
    if (off == null && from > 0) lines = lines.slice(1);
    return { lines, off: from + Buffer.byteLength(text.slice(0, end)) };
  } finally { fs.closeSync(fd); }
}

// The event log since last time: waits per resource, and failed, stopped and
// lost jobs and crashes, with what closes them.
function readEvents(st, t) {
  const { lines, off } = tail(EVENTS, st.off);
  st.off = off;
  const stops = new Map();
  for (const line of lines) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.kind === 'start' && e.type === 'run' && e.res?.[0]) {
      const w = (st.waits[e.res[0]] ||= []);
      w.push(e.ms || 0);
      if (w.length > WAITS_KEPT) w.splice(0, w.length - WAITS_KEPT);
    } else if (e.kind === 'override' && e.act === 'stop' && e.id != null) stops.set(e.id, e.by || 'someone');
    else if (e.kind === 'end' && e.type === 'run') {
      // A later success of the same command closes its failures.
      if (e.code === 0 && e.key) for (const x of st.ended) if (x.key === e.key && !x.fixedAt) x.fixedAt = e.at;
      const by = stops.get(e.id);
      const x = { at: e.at, id: e.id, who: e.who, res: e.res, cmd: e.cmd, purpose: e.purpose, key: e.key, code: e.code, prio: e.prio, due: e.due };
      if (by || STOPPED.has(e.code)) st.ended.push({ kind: 'stopped', ...x, by: by || null });
      else if (e.code != null && e.code !== 0) st.ended.push({ kind: 'failed', ...x });
    } else if (e.kind === 'recovered') st.ended.push({ kind: e.kind, at: e.at, file: e.file, saved: e.saved, from: e.from, kept: e.kept, using: e.using });
    else if (e.kind === 'lockstuck') st.ended.push({ kind: e.kind, at: e.at, key: e.key, pid: e.pid, cmd: e.cmd, held: e.held });
    else if (e.kind === 'lost' || e.kind === 'crash') st.ended.push({ kind: e.kind, at: e.at, who: e.who, cmd: e.cmd, code: e.code, why: e.why, verb: e.verb });
  }
  st.ended = st.ended.filter(x => t - x.at < EVENT_KEEP);
}

// The hook's own failures (src/guard.mjs logError): when, and what.
function readHook(st, t) {
  const { lines, off } = tail(GUARD_LOG, st.hookOff, 64 * 1024);
  st.hookOff = off;
  for (const line of lines) {
    const m = line.match(/^(\S+)\s+(.*)$/);
    const at = m && Date.parse(m[1]);
    if (at) st.hook.push({ at, msg: m[2].slice(0, 200) });
  }
  st.hook = st.hook.filter(x => t - x.at < CALM_AFTER);
}

// Services: down, or started again by launchd after exiting with an error.
function readServices(st, t) {
  if (st.svcAt && t - st.svcAt < SERVICES_EVERY) return;
  st.svcAt = t;
  const health = serviceHealth();
  for (const [k, h] of Object.entries(health)) {
    const was = st.svc[k];
    if (was && h.runs > was.runs && h.exit && h.exit !== 0) st.restarts.push({ k, at: t, exit: h.exit, runs: h.runs - was.runs });
    st.svc[k] = { ...h };
  }
  for (const k of Object.keys(st.svc)) if (!health[k]) delete st.svc[k];
  st.restarts = st.restarts.filter(r => t - r.at < CALM_AFTER);
}

// What uses the most memory, machine-wide, grouped the way a person closes
// things: an app with all its helpers, Safari's pages, the simulator, each
// Claude session, and dibs's own jobs by number. Top five.
export function memoryUsers(s, procs, use) {
  const sessions = new Map(sessionFiles().map(x => [x.pid, x]));
  const owner = new Map();
  for (const l of s.leases || []) if (l.kind === 'run') for (const pid of treeOf(l, s, procs)) owner.set(pid, l);
  const groups = new Map();
  for (const p of procs) {
    const bytes = use.get(p.pid);
    if (!bytes) continue;
    const l = owner.get(p.pid);
    const [name, cmd] = l ? [job(l)] : appOf(p, sessions);
    const g = groups.get(name) || { name, bytes: 0, n: 0, dibs: !!l, ...(l && { id: l.id }), ...(cmd && { cmd: true }) };
    g.bytes += bytes; g.n++;
    groups.set(name, g);
  }
  return [...groups.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 5);
}

// [name, true when it's named by its command]: one of those may be many separate processes.
function appOf(p, sessions) {
  const a = p.args || '';
  if (/\blaunchd_sim\b|\/CoreSimulator\/Devices\/|\.simruntime\//.test(a)) return ['the iOS Simulator'];
  if (/com\.apple\.WebKit\.(WebContent|GPU|Networking)/.test(a)) return ['Safari and other web pages'];
  if (/(^|\/)claude(\s|$)/.test(a)) {
    const x = sessions.get(p.pid);
    return [x?.name ? `Claude Code session ${x.name}` : `Claude Code (pid ${p.pid})`];
  }
  const app = a.match(/\/([^/]+)\.app\//);
  if (app) return [app[1]];
  // A script under an interpreter is the script: "node" alone says nothing about which.
  const [cmd, ...args] = a.split(/\s+/);
  const name = path.basename(cmd || `pid ${p.pid}`);
  const script = INTERPRETERS.test(name) && args.find(x => !x.startsWith('-'));
  return [script ? `${name} ${path.basename(script)}` : name, true];
}

const INTERPRETERS = /^(node|bun|deno|python3?(\.\d+)?|ruby|perl)$/;
// A command's count when it's more than one: 25 short-lived curls (2026-11-05) read as one big curl otherwise.
const sized = g => `${g.name} (${gb(g.bytes).replace(/G$/, ' GB')}${g.n > 1 && g.name.startsWith('Safari') ? `, ${g.n} pages` : g.n > 1 && g.cmd ? `, ${g.n} processes` : ''})`;

// Every alert the state calls for now: { id, cause, level, title, fix, after?, at? }.
// level: urgent (a person is held up or dibs is broken), warn, or note.
export function detect({ s, cfg, hist, m, t, st, users }) {
  const out = [];
  const waiting = (s.queue || []).filter(q => q.pid);
  const verdicts = new Map(waiting.map(q => [q.id, verdict(s, q, cfg, hist, t)]));

  // A job waiting far longer than its resource usually makes anyone wait.
  for (const q of waiting) {
    const v = verdicts.get(q.id);
    if (v.ok) continue;
    const usual = Math.max(0, ...q.res.map(r => median(st.waits[r] || [])));
    const waited = t - q.enq;
    if (waited < Math.max(WAIT_FLOOR, WAIT_TIMES * usual)) continue;
    out.push({ id: `wait:#${q.id}`, cause: 'wait', level: personWaits(q) ? 'urgent' : 'warn', job: q.id, who: q.who, at: q.enq,
      ...(pressed(v) && !users && { want: 'users' }), facts: { is: 'wait', what: task(q), on: v.rule === 'disk' || v.rule === 'drain' ? 'disk' : pressed(v) ? 'memory' : 'turn' },
      title: `${job(q)} has waited ${minutes(waited)}${usual >= MIN ? `, where ${q.res[0]} usually takes ${minutes(usual)}` : ''}${personWaits(q) ? `, and it's ${typeof q.by === 'number' ? `due by ${stamp(q.by, t)}` : q.prio}` : ''}`,
      why: `Waiting for ${waitingText(s, q, v, cfg, hist, t, m)}`, ...waitFix(s, q, v, t, users) });
  }

  // Memory holding new jobs back.
  const held = waiting.filter(q => pressed(verdicts.get(q.id)));
  if (held.length) {
    const swap = held.some(q => /^swap/.test(verdicts.get(q.id).rule));
    const list = users || [];
    const close = list.filter(g => !g.dibs);
    const ours = list.filter(g => g.dibs);
    // Something the person knows by its name: a script or a helper isn't theirs to close.
    const app = close.find(g => !g.cmd);
    out.push({ id: 'memory', cause: 'memory', level: 'urgent', after: PRESSURE_AFTER, at: Math.min(...held.map(q => q.enq)), ...(!users && { want: 'users' }),
      facts: { is: 'memory', close: app ? { name: app.name, bytes: app.bytes } : null },
      // The person reads agents and their work, not job numbers (2026-11-27).
      title: `${swap ? 'Swap' : 'Memory'} is holding back ${andList(held.slice(0, 2).map(job))}${held.length > 2 ? ` and ${held.length - 2} more` : ''}`,
      why: `Waiting for ${waitingText(s, held[0], verdicts.get(held[0].id), cfg, hist, t, m)}`,
      detail: list.length ? `Using the most memory: ${list.map(sized).join(', ')}.` : '',
      ...memoryFix(list) });
  }

  // A slot held by a run that has used no CPU for a long while someone waits for it.
  for (const l of s.leases || []) {
    const idle = stuckFor(l, t);
    if (!idle) continue;
    const behind = waiting.filter(q => q.res.some(r => l.res.includes(r)));
    if (!behind.length) continue;
    out.push({ id: `idle:#${l.id}`, cause: 'idle', level: behind.some(personWaits) ? 'urgent' : 'warn', job: l.id, who: l.who, at: l.idleSince, facts: { is: 'idle', what: task(l), quiet: idle, behind: behind.length },
      title: `${job(l)} has held ${l.res.join(', ')} for ${minutes(t - l.start)} and used no CPU for ${minutes(idle)}, while ${behind.length} job${behind.length > 1 ? 's wait' : ' waits'}`,
      fix: "A job waiting on the network or another machine uses no CPU either. Stopping it ends it and lets the next job start.", run: `dibs stop ${l.id}` });
  }

  // A job far below its own earlier rate, or running several times as long as the same
  // command usually takes (src/jobprogress.mjs slowness, which needs real history and a
  // big gap). On 2026-11-27 a solver held the machine 7 hours at a sixth of its speed
  // while a test waited 6 behind it, and nobody knew. dibs never stops it: whoever owns it decides.
  for (const l of s.leases || []) {
    const sl = slowness(l, hist, t);
    if (!sl) continue;
    const behind = waiting.filter(q => q.res.some(r => l.res.includes(r)));
    const names = andList([...behind.slice(0, 2).map(job), ...(behind.length > 2 ? [`${behind.length - 2} more`] : [])]);
    out.push({ id: `slow:#${l.id}`, cause: 'slow', level: behind.some(personWaits) ? 'urgent' : behind.length ? 'warn' : 'note', job: l.id, who: l.who,
      facts: { is: 'slow', what: task(l), how: slowText(sl), behind: behind.length },
      title: `${job(l)} ${slowText(sl)}${behind.length ? `, while ${names} ${behind.length > 1 ? 'wait' : 'waits'} behind it` : ''}`,
      fix: `dibs won't stop it. ${l.who} decides: if it's stuck or no longer worth the wait, stopping it lets ${behind.length ? 'the next one' : 'other work'} start; if it's working, leave it.`,
      run: `dibs stop ${l.id}` });
  }

  // Jobs that failed, were stopped, or were lost, and dibs's own crashes. An
  // agent's test run failing while it works is normal: on 2026-11-03 one
  // session's 53 failed test runs filled the list. What's loud is what the
  // person cares about: a deploy, a job a person waits on (high, urgent or
  // --by), the same command failing REPEATS times in a row, a lost job and a
  // crash. The rest is quiet: in dibs alerts --all only.
  const failed = new Map();
  for (const x of st.ended) {
    if (x.fixedAt) continue;
    if (x.kind === 'failed' && matters(x)) {
      out.push({ id: `failed:#${x.id}`, cause: 'ended', level: 'warn', at: x.at, job: x.id, who: x.who, facts: { is: 'failed', what: task(x) },
        title: `${job(x)} failed at ${stamp(x.at, t)} (exit ${x.code})${x.due ? `, and it was due by ${stamp(x.due, t)}` : x.prio === 'urgent' || x.prio === 'high' ? `, and it was ${x.prio}` : ''}`,
        fix: `${x.who} is the one to fix it; this closes when the same command passes.` });
    } else if (x.kind === 'failed') {
      // Failures of the exact same command, all since its last pass (a pass closes the ones before it).
      const k = `${x.who}|${x.cmd || (x.res || []).join(',')}`;
      const g = failed.get(k) || { ...x, n: 0, first: x.at };
      g.n++; g.at = Math.max(g.at, x.at); g.code = x.code;
      failed.set(k, g);
    } else if (x.kind === 'stopped') {
      // Stopped on purpose (exit 143 or 137, or dibs stop): on record in dibs alerts --all, nowhere louder.
      out.push({ id: `stopped:#${x.id}`, cause: 'ended', level: 'note', at: x.at, job: x.id, who: x.who, quiet: true,
        title: `${job(x)} was stopped${x.by ? ` by ${x.by}` : ''} at ${stamp(x.at, t)}${x.code != null ? ` (exit ${x.code})` : ''}`,
        fix: `Nothing else waits on it. It runs again only if ${x.who} starts it again.` });
    } else if (x.kind === 'lost') {
      out.push({ id: `lost:${x.at}`, cause: 'ended', level: 'urgent', at: x.at, who: x.who, facts: { is: 'lost', ran: x.code === 77 },
        title: `${x.who}'s job was lost${x.code === 77 ? ' after it started' : ' before it started'} at ${stamp(x.at, t)}: ${x.why || what(x)}`,
        fix: x.code === 77 ? 'It may have run. Check what it changed before running it again.' : 'It never ran, so it\'s safe to run again.' });
    } else if (x.kind === 'lockstuck') {
      // Open while that same holder still has the lock; it closes the moment it lets go.
      const now = heldBy(paths.lock);
      if (now?.key !== x.key) continue;
      out.push({ id: `lockstuck:${x.key}`, cause: 'dibs', level: 'urgent', at: x.at - x.held, facts: { is: 'stuck', pid: x.pid, held: now.held },
        title: `dibs is stuck behind pid ${x.pid}${x.cmd ? ` (${x.cmd.slice(0, 80)})` : ''}: it has held the state lock for ${minutes(now.held)}, and every dibs command waits for it`,
        fix: `Ending pid ${x.pid} frees the lock, and every dibs command goes on at once.`, run: `kill ${x.pid}` });
    } else if (x.kind === 'recovered') {
      // A state file that didn't parse, put right (src/durable.mjs heal): what came back, what didn't.
      const name = path.basename(x.file);
      if (x.using) {
        // The person's config.json, never written over: open until it parses again.
        let fixed = false;
        try { fixed = !!parsed(fs.readFileSync(x.file, 'utf8')); } catch {}
        if (!fixed) out.push({ id: `recovered:${x.at}`, cause: 'dibs', level: 'warn', at: x.at, facts: { is: 'settings', from: stamp(x.from, t) },
          title: `${name} isn't valid JSON since ${stamp(x.at, t)}, so dibs runs on its copy from ${stamp(x.from, t)}: changes made to it since aren't used`,
          fix: `Fix ${x.file}, or remove it to get the defaults back. This closes once it reads.` });
        continue;
      }
      out.push({ id: `recovered:${x.at}`, cause: 'dibs', level: 'warn', at: x.at, facts: { is: 'file', from: x.from ? stamp(x.from, t) : null },
        title: x.from
          ? `${name} was broken at ${stamp(x.at, t)}, and dibs put back its copy from ${stamp(x.from, t)}${x.kept ? ` (${x.kept})` : ''}: whatever changed after that is lost`
          : `${name} was broken at ${stamp(x.at, t)}, and with no earlier copy dibs started it empty: what it held is lost`,
        fix: `${name !== 'state.json' ? '' : x.from ? 'A running job missing from the copy keeps running untracked, and a waiter missing from it was told to run again (exit 75). '
          : 'Running jobs keep running untracked, and waiters were told to run again (exit 75). '}`
          + `The broken file is kept at ${x.saved}. dibs doctor checks every other file.`, run: 'dibs doctor' });
    } else if (x.kind === 'crash') {
      out.push({ id: `crash:${x.at}`, cause: 'dibs', level: 'urgent', at: x.at, who: x.who, facts: { is: 'crash' },
        title: `dibs crashed at ${stamp(x.at, t)} running dibs ${x.verb || ''} for ${x.who}`,
        fix: "It's a bug in dibs, not in the agent's work. Report it.", run: `dibs ask "crash in dibs ${x.verb || ''}"` });
    }
  }
  for (const [k, g] of failed) {
    const loud = g.cmd && g.n >= REPEATS;
    out.push({ id: `failed:${hash(k)}`, cause: 'ended', level: loud ? 'warn' : 'note', at: g.first, last: g.at, who: g.who, ...(!loud && { quiet: true }), facts: { is: 'failed', what: task(g) },
      title: `${g.who}'s run "${what(g)}" failed${g.n > 1 ? ` ${g.n} times in a row, last` : ''} at ${stamp(g.at, t)} (exit ${g.code})`,
      fix: `${g.who} is the one to fix it; this closes when the same command passes.` });
  }

  // dibs itself.
  for (const [k, h] of Object.entries(st.svc || {}))
    if (!h.running)
      out.push({ id: `service:${k}`, cause: 'dibs', level: 'urgent', facts: { is: 'service', name: k },
        title: `dibs's ${k} service isn't running${h.exit ? ` (it last exited with code ${h.exit})` : ''}: ${h.what}`,
        fix: `Start it again. Why it stopped is in ~/.dibs/${logName(k)}.`, run: 'dibs on' });
  for (const k of new Set((st.restarts || []).map(r => r.k))) {
    const rs = st.restarts.filter(r => r.k === k);
    const last = rs[rs.length - 1];
    out.push({ id: `restart:${k}`, cause: 'dibs', level: 'warn', at: rs[0].at, facts: { is: 'restart' },
      title: `dibs's ${k} service crashed (exit ${last.exit}) and launchd started it again${rs.length > 1 ? `, ${rs.length} times in the last hour` : ''}, last at ${stamp(last.at, t)}`,
      fix: `Why is in ~/.dibs/${logName(k)}. Report it.`, run: `dibs ask "the ${k} service keeps exiting with ${last.exit}"` });
  }
  if (st.hook?.length) {
    const last = st.hook[st.hook.length - 1];
    out.push({ id: 'hook', cause: 'dibs', level: 'warn', at: st.hook[0].at, facts: { is: 'hook', n: st.hook.length },
      title: `The Claude Code hook failed ${st.hook.length} time${st.hook.length > 1 ? 's' : ''} in the last hour, last at ${stamp(last.at, t)}: ${last.msg}`,
      fix: "Those tool calls ran without dibs's checks. Report it.", run: `dibs ask "hook: ${last.msg.slice(0, 60)}"` });
  }

  // The hard stop (src/preempt.mjs hardStop): a job paused under 1 GB free, whatever it was.
  for (const l of s.leases.filter(x => x.pauses?.some(p => p.hard)))
    out.push({ id: `hardstop:#${l.id}`, cause: 'disk', level: 'urgent', job: l.id, who: l.who, at: l.pausedAt, facts: { is: 'hardstop', what: task(l) },
      title: `Free disk fell under 1 GB, so dibs paused ${job(l)}, the job writing the most. It resumes once 2 GB is free`,
      fix: diskFix() });

  // The machine itself, from the throttle watcher.
  let cpu = null;
  try { cpu = JSON.parse(fs.readFileSync(CPU_FILE, 'utf8')); } catch {}
  if (cpu && t - cpu.at < CPU_FRESH) {
    if (cpu.stuckSince && !cpu.swapping)
      out.push({ id: 'cores', cause: 'machine', level: 'urgent', after: STUCK_AFTER, at: cpu.stuckSince, facts: { is: 'cores' },
        title: `The load is ${cpu.load} on ${cpu.cores} cores while ${cpu.idle}% of the CPU sits idle: work is ready to run and some cores have stopped taking it`,
        fix: 'Restart the Mac. On 2026-11-10 nothing else brought its cores back. Until then dibs moves nothing to background priority.' });
    for (const o of cpu.orphans || [])
      out.push({ id: `orphan:${o.pid}`, cause: 'machine', level: 'warn', facts: { is: 'orphan', what: `${o.name} ${o.pid}`, hours: Math.round(o.age / HOUR) },
        title: `${o.name} ${o.pid} has run ${Math.round(o.age / HOUR)} hours outside dibs, using ${Math.round(o.cpu / HOUR)} CPU-hours, and its script ${o.script} is gone`,
        fix: "Its script is gone, as happens when the session that started it has ended. dibs didn't start it, so it leaves it running.", run: `kill ${o.pid}` });
  }

  // Disk under the floor: nothing new starts.
  const floor = bytes(cfg.minDisk || '0');
  if (floor && m.diskFree != null && m.diskFree < floor)
    out.push({ id: 'disk', cause: 'disk', level: 'urgent', facts: { is: 'disk', free: m.diskFree },
      title: `Free disk is ${gb(m.diskFree).replace(/G$/, ' GB')}, and dibs keeps ${keptFree(cfg)}, so only jobs that write next to nothing start; the rest wait for room`,
      fix: diskFix() });
  return out;
}

// What a boost does to a waiter, said as a fact: whether to use it is the person's call or its agent's.
const BOOST_MOVES = 'High priority moves a waiter 1 hour ahead in line, urgent 2 hours.';

// What holds a long-waiting job and what would let it start: { fix } in plain
// words for the person, and { run }, the command an agent types for it.
function waitFix(s, q, v, t, users) {
  const boost = { run: `dibs boost ${q.id} urgent -m "why"` };
  if (v.rule === 'slot' || v.rule === 'files' || v.rule === 'together') {
    // With one deploy per project (the per-repo lock), the one in the way is this project's.
    const on = (s.leases || []).filter(x => x.res.includes(v.on));
    const l = on.find(x => q.repo && x.repo === q.repo) || on[0] || v.ahead;
    if (l && stuckFor(l, t)) return { fix: `${job(l)} holds ${v.on} and has done nothing for ${minutes(stuckFor(l, t))}: stopping it lets this one start.`, run: `dibs stop ${l.id}` };
    // The yield protocol (src/preempt.mjs): a --pausable job steps aside for urgent work by itself; any other is never stopped by dibs.
    if (l) return { fix: `${job(l)} has had ${v.on} for ${minutes(t - l.start)}. High priority moves a waiter 1 hour ahead in line, urgent 2 hours. ${l.pausable
      ? 'It was started with --pausable: for urgent or high work, dibs pauses it, or has it save its progress and step aside, and picks it up again after.'
      : "dibs doesn't stop a job not started with --pausable."}`, ...boost };
  }
  if (v.rule === 'ahead' && v.ahead) return { fix: `${job(v.ahead)} is ahead of it. ${BOOST_MOVES}`, ...boost };
  // What uses the memory, said here: an alert that points at another one that isn't there is no help.
  if (pressed(v)) return memoryFix(users || []);
  if (v.rule === 'memory') {
    const big = (s.leases || []).filter(l => l.mem).sort((a, b) => b.mem - a.mem).slice(0, 3);
    return { fix: `dibs's memory is handed out to running jobs${big.length ? `, the biggest ${andList(big.map(l => `${job(l)} with ${gb(l.mem).replace(/G$/, ' GB')}`))}` : ''}. It starts as they end; if it can't wait, move it up.`, ...boost };
  }
  if (v.rule === 'disk' || v.rule === 'drain') return { fix: diskFix() };
  if (v.rule === 'load') return { fix: 'The machine is past its load limit, where normal and lower work waits. High and urgent work starts past it.', run: `dibs boost ${q.id} high -m "why"` };
  if (v.rule === 'cpu') return { fix: `The cores dibs hands out are in use, and waiters get them as they free up, in line order. ${BOOST_MOVES}`, run: `dibs boost ${q.id} high -m "why"` };
  if (v.rule === 'idle') return { fix: 'It runs at idle priority, which waits while anyone else waits. At normal priority it takes its turn in arrival order.', run: `dibs boost ${q.id} normal` };
  if (v.rule === 'reset') return { fix: `${v.on} is being reset after the last job; if that takes too long, check its onRelease in ~/.dibs/config.json.` };
  return { fix: BOOST_MOVES, ...boost };
}

// What to close, from the biggest memory users on the machine.
function memoryFix(list) {
  const close = list.filter(g => !g.dibs), ours = list.filter(g => g.dibs);
  if (close.length) return { fix: `Close what you can of ${andList(close.slice(0, 3).map(sized))}. dibs won't close apps it didn't start.${ours.length ? ` Or stop ${ours[0].name}.` : ''}`,
    ...(ours.length && { run: `dibs stop ${ours[0].id}` }) };
  if (ours.length) return { fix: `dibs's own jobs use it: stopping ${ours[0].name} frees the most.`, run: `dibs stop ${ours[0].id}` };
  return { fix: "Close apps you aren't using; dibs won't close what it didn't start." };
}

function diskFix() {
  return `Free disk: build output, caches and scratch folders${hogHint()}${useHint()}${reportHint()}.`;
}

const median = xs => { if (!xs.length) return 0; const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
const hash = k => { let h = 5381; for (const c of String(k)) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return h.toString(36); };

// Open what's new, keep what's still true, and close the rest with when.
export function merge(st, found, t) {
  const live = new Set();
  for (const c of found) {
    // Since when the problem itself began (the job queued, the first failure), not this scan.
    if (c.after && t - (st.seen[c.id] ??= c.at ?? t) < c.after) continue;
    if (st.dismissed[c.id]) continue;
    live.add(c.id);
    const { after, want, at, ...a } = c;
    st.open[c.id] = { ...a, since: at ?? st.open[c.id]?.since ?? (after ? st.seen[c.id] : t), resolvedAt: null };
  }
  const pending = new Set(found.map(c => c.id));
  for (const id of Object.keys(st.seen)) if (!pending.has(id)) delete st.seen[id];
  for (const [id, a] of Object.entries(st.open)) {
    if (live.has(id)) continue;
    st.resolved.push({ ...a, resolvedAt: t, ...(st.dismissed[id] && { dismissed: true }) });
    delete st.open[id];
  }
  st.resolved = st.resolved.filter(a => t - a.resolvedAt < DAY).slice(-200);
  for (const [id, at] of Object.entries(st.dismissed)) if (t - at > DAY) delete st.dismissed[id];
}

// Read what's new and bring alerts.json up to date, unless another process
// did within SCAN_EVERY. Returns the list to show. Never throws: the board,
// the watcher and the page call it, and none of them may fail over an alert.
export function scan({ s, cfg, hist, m = machine(), t = now(), force = false, watcher = false } = {}) {
  try {
    const was = load();
    if (!force && was.at && t - was.at < (watcher || !watching() ? SCAN_EVERY : READER_EVERY)) return shown(was, t);
    const st = locked(() => {
      const st = load();
      // Alerts made by older rules aren't resolved, only no longer said that way: start the open list over.
      if (st.rules !== RULES) { st.open = {}; st.seen = {}; st.rules = RULES; }
      readEvents(st, t);
      readHook(st, t);
      readServices(st, t);
      let users = st.top && t - st.top.at < TOP_EVERY ? st.top.list : null;
      let found = detect({ s, cfg, hist, m, t, st, users });
      // The machine-wide reading only once memory is what holds jobs back.
      if (!users && found.some(a => a.want === 'users')) {
        // Memory first, then the process table it's named from: both as they are now.
        const use = memoryUse();
        users = memoryUsers(s, processesNow(), use);
        st.top = { at: t, list: users };
        found = detect({ s, cfg, hist, m, t, st, users });
      }
      merge(st, found, t);
      st.at = t;
      save(st);
      return st;
    });
    return shown(st || load(), t);
  } catch (e) {
    // The one thing that may not fail quietly is this.
    return [{ id: 'alerts', cause: 'dibs', level: 'urgent', since: t, resolvedAt: null,
      title: `dibs couldn't check for problems: ${String(e?.message || e).split('\n')[0]}`,
      fix: `It's a bug in dibs. Report it: dibs ask "alerts: ${String(e?.message || e).slice(0, 60)}"` }];
  }
}

// Open alerts, worst first, then the ones resolved in the last RESOLVED_SHOWN.
const RANK = { urgent: 0, warn: 1, note: 2 };
export function shown(st, t = now(), all = false) {
  const open = Object.values(st.open || {}).filter(a => all || !a.quiet).sort((a, b) => RANK[a.level] - RANK[b.level] || b.since - a.since);
  const gone = (st.resolved || []).filter(a => all || (!a.quiet && t - a.resolvedAt < RESOLVED_SHOWN)).sort((a, b) => b.resolvedAt - a.resolvedAt);
  return [...open, ...gone];
}

// The alerts as last scanned, for a reader that has no state to scan with (src/brief.mjs).
export const known = (t = now()) => shown(load(), t);

// Close one alert, or all, for a day; a cause that comes back after that opens it again.
export function dismiss(which, t = now()) {
  return locked(() => {
    const st = load();
    const ids = which === 'all' ? Object.keys(st.open) : Object.keys(st.open).filter(id => id === which || id === `#${which}` || id.endsWith(`:#${which}`) || id.endsWith(`:${which}`));
    for (const id of ids) st.dismissed[id] = t;
    merge(st, Object.values(st.open).filter(a => !ids.includes(a.id)), t);
    save(st);
    return ids;
  }) || [];
}

// The plain board is what agents read between steps: a failure, a stop or a
// lost job is on it for this long after it happened, then only in the alerts
// (the page, the app, dibs alerts), which the person reads.
export const BOARD_KEEP = 30 * MIN;
export const onBoard = (a, t = now()) => a.cause !== 'ended' || t - (a.last ?? a.since) < BOARD_KEEP;

// The board's lines for the alerts: each open one with its fix, worst first,
// then the ones resolved lately, with when.
export function alertLines(list, t = now()) {
  const out = [];
  for (const a of list) {
    if (a.resolvedAt) out.push(dim(`Resolved at ${stamp(a.resolvedAt, t)}${a.dismissed ? ' (dismissed)' : ''}: ${a.title}.`));
    else {
      const paint = a.level === 'urgent' ? red : a.level === 'warn' ? amber : x => x;
      out.push(paint(`${a.level === 'note' ? '' : '! '}${a.title} (since ${stamp(a.since, t)}).`), wrap(`  Fix: ${a.fix}${a.run ? ` (${a.run})` : ''}`, '  '));
    }
  }
  return out;
}

// dibs alerts [--json] [--all] | dibs alerts dismiss <id|all>
export function alerts(args, cfg) {
  if (args[0] === 'dismiss') {
    const which = args.slice(1).join(' ') || die('dismiss which? dibs alerts lists them by id, or: dibs alerts dismiss all');
    const ids = [...new Set(args.slice(1).flatMap(x => dismiss(x.replace(/^#/, ''))))];
    return console.log(ids.length ? `Dismissed ${andList(ids)} for a day. If the cause is still there after that, it opens again.`
      : `No open alert matches ${which}. dibs alerts lists them.`);
  }
  const t = now();
  tableFirst();
  const s = withState(s => { markIdle(s); return s; });
  let list = scan({ s, cfg, hist: history(), t, force: true });
  if (args.includes('--all')) list = shown(load(), t, true);
  if (args.includes('--json')) return console.log(JSON.stringify(list, null, 1));
  const quiet = args.includes('--all') ? 0 : Object.values(load().open).filter(a => a.quiet).length;
  const more = quiet ? dim(`${quiet} more not worth your attention (agents' own test runs failing, jobs stopped on purpose): dibs alerts --all`) : '';
  if (!list.length) return console.log(['Nothing is wrong that dibs can see. Open problems and what fixes them show here, and on the board.', more].filter(Boolean).join('\n'));
  console.log(alertLines(list, t).join('\n'));
  if (more) console.log(`\n${more}`);
  const open = list.filter(a => !a.resolvedAt);
  if (open.length) console.log(dim(`\nIds, for dibs alerts dismiss <id>: ${open.map(a => a.id).join(', ')}`));
}
