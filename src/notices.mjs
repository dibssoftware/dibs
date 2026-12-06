// Notices about an agent's own jobs, left in its inbox (src/talk.mjs) so the
// guard hook hands each over once, beside its next tool call. Most agents have
// nobody watching the board for them: this is how they hear that a job of
// theirs looks stuck while others wait, or was paused for low disk or memory
// and shouldn't be run again.
//
// The scan reads state.json without its lock (writes are renames, so it is
// always whole) and runs from processes that are alive anyway: every waiting
// dibs and every running one. Each notice has a name (idle:#12), so however
// many of them scan, an agent hears about each thing once.
import fs from 'node:fs';
import path from 'node:path';
import { paths, HOME } from './config.mjs';
import { peek, history } from './state.mjs';
import { notify } from './talk.mjs';
import { minutes, stuckFor, slowText, andList } from './plain.mjs';
import { slowness, LONG_OVER } from './jobprogress.mjs';
import { stuckLeases } from './acquire.mjs';
import { now, callerPid, clock } from './util.mjs';
import { sessionFiles } from './proc.mjs';
import { read as readPosts, tasks, QUIET_AFTER, FILE as POSTS } from './progress.mjs';
import { quoted } from './style.mjs';
import { described } from './declare.mjs';
import { writeWhole } from './durable.mjs';

// Which runs look stuck and which used more memory than they asked for is
// decided where the board decides it (stuckLeases, l.overAsk), so the notice
// and the board never disagree. This file only delivers.
// How often one process looks. The facts change on a scale of minutes.
export const NOTICE_EVERY = 20e3;

let last = 0;
const sent = new Set();

const what = l => `#${l.id} ("${described(l)}"${l.cmd ? `, ${l.cmd.slice(0, 60)}` : ''})`;

// [lease, once, text, quiet] for each notice the state holds, for the lease's agent. quiet: it
// asks nothing of the agent now, so it doesn't wake a dibs listen (src/talk.mjs notify).
// hist: run history, for a job running several times its usual time (src/jobprogress.mjs).
export function noticesIn(s, t = now(), hist = []) {
  const out = [];
  const waiting = (s.queue || []).filter(q => q.pid);
  const stuck = new Set(stuckLeases({ queue: [], leases: [], ...s }, t));
  for (const l of s.leases || []) {
    const others = waiting.filter(q => q.res.some(r => l.res.includes(r)));
    if (stuck.has(l) && others.length)
      out.push([l, `idle:#${l.id}`, `your job ${what(l)} has used no CPU for ${minutes(stuckFor(l, t))} while ${others.length} other `
        + `${others.length === 1 ? 'job waits' : 'jobs wait'} for ${l.res.join(', ')}. A job waiting on the network or another machine uses no CPU either. `
        + `Ending it frees the turn: stop the tool call or background task running it, or kill ${l.pid} (its dibs run, which takes the whole job down).`]);
    // A job over its memory plan gets no notice: dibs plans its next runs from what it used
    // (src/measure.mjs sized), so there's nothing for the agent to do. These were 25 of 223
    // notices in the week to 2026-12-06, one telling an agent that asked 6.0 GB and used 6.1
    // to pass --mem 7G next time. Its own run still says it once on stderr (tellOverAsk).
    if (l.loadPast)
      out.push([l, `loadpast:#${l.id}`, `your job ${what(l)} waited ${minutes(l.loadWaited || 0)} for the machine's load to fall, so it started anyway at background priority on the efficiency cores. `
        + 'It runs slower there. If a person is waiting on it now, raise it: dibs boost ' + l.id + ' high -m "why".', true]);
    // Far off its own pace: the agent hears once, with who waits behind it. dibs never stops it.
    const sl = slowness(l, hist, t);
    if (sl) {
      const behind = others.slice(0, 3).map(q => `${q.who}${q.purpose ? `'s "${described(q)}"` : ''}`);
      out.push([l, `slow:#${l.id}`, `your job ${what(l)} ${slowText(sl)}`
        + `${others.length ? `, while ${andList(others.length > 3 ? [...behind, `${others.length - 3} more`] : behind)} ${others.length > 1 ? 'wait' : 'waits'} behind it for ${l.res.join(', ')}` : ''}. `
        + `dibs won't stop it. If it's stuck or no longer worth it, end it: stop the tool call or background task running it, or kill ${l.pid} (its dibs run). If it's working, leave it`
        + `${l.progress ? '' : '; reporting progress from it (dibs progress 40%) lets dibs tell slow from stuck next time'}.`, !others.length]);
    }
    const watcher = (l.pauses || []).filter(p => p.watcher && !p.gone);
    if (l.pausedAt && watcher.length)
      out.push([l, `paused:#${l.id}:${l.pausedAt}`, `your job ${what(l)} was paused because free ${watcher.some(p => p.disk) ? 'disk' : 'memory'} is low. `
        + "It keeps its turn and resumes by itself when there's room: don't run it again or end it.", true]);
  }
  return out;
}

// Leave the notices the state holds, at most every NOTICE_EVERY ms from this process.
// Never throws: a notice is a nicety, and its callers are mid-wait or mid-run.
export function noticeScan(t = now()) {
  if (t - last < NOTICE_EVERY) return;
  last = t;
  try {
    const s = JSON.parse(fs.readFileSync(paths.state, 'utf8'));
    // History only matters to a job that has run long enough to be long (src/jobprogress.mjs LONG_OVER).
    const hist = (s.leases || []).some(l => l.kind === 'run' && t - l.start > LONG_OVER) ? history() : [];
    for (const [l, once, text, quiet] of noticesIn(s, t, hist)) {
      if (sent.has(once)) continue;
      sent.add(once);
      notify(l, once, text, { quiet: !!quiet });
    }
  } catch {}
}

// One nudge per task, ever: on 2026-11-03, 5 of 35 notices were these, and agents
// were posting progress only to stop them; on 2026-11-28 an agent read one every 45
// minutes. Kept a day, as long as a task can stay open without a post.
export const NAG_KEEP = 864e5;
// An agent with no job running or waiting, and none run in this long, isn't
// working now: its open task waits quietly for it to come back.
export const AWAY_AFTER = 30 * 6e4;
const NAGS = path.join(HOME, 'nags.json');

// [to, once, text, task, quiet, close] for each task still in progress that needs a word
// from whoever posted it: past its ETA, or with no post for QUIET_AFTER.
// Expired tasks are let go. Only tasks posted from a Claude Code session: the
// hook is how the notice arrives. A subagent's task is nudged to that subagent;
// once it has ended (ended(k)), dibs closes the task (close: the task to close) and its
// lead hears once: it read "let go 5 hr 15 min from now" (2026-11-28), hours of an open
// task nobody would post to again.
// nagged: which tasks were nudged, and when; working(k): whether the agent the notice
// would go to has worked since its last post (a nudge on a timer alone came at 11 PM with
// nothing changed, 2026-11-28); running(k): whether a dibs job of its is running or waiting,
// which is progress the person already sees, so it isn't nudged then.
// Every nudge is quiet: it asks for a post, not for the agent to wake (src/talk.mjs notify).
export function progressNoticesIn(posts, t = now(), { nagged = {}, working = () => true, ended = () => false, running = () => false } = {}) {
  const out = [];
  for (const k of tasks(posts, t)) {
    if (k.state !== 'doing' || !k.session) continue;
    const task = `${k.who}:${k.agentId || 'main'}:${k.task || k.project}`;
    const name = k.task ? `"${k.task}"` : `in ${k.project || 'this folder'}`;
    if (k.agentId && ended(k)) {
      const lead = `${task}:lead`;
      if (nagged[lead]) continue;
      out.push([{ sessionId: k.session, who: k.who }, `left:${task}`, `your subagent ${k.label || k.agentId.slice(0, 8)} ended with its progress task ${name} still open `
        + `(last post at ${clock(k.last)}), so dibs closed it. If the work goes on, post it under your own task.`, lead, true, k]);
      continue;
    }
    // A post this recent is fresh, even past its ETA: the agent just said where it stands.
    if (nagged[task] || t - k.last <= QUIET_AFTER || running(k) || !working(k)) continue;
    const to = { sessionId: k.session, who: k.who, ...(k.agentId && { agentId: k.agentId }) };
    const again = (...more) => quoted(['dibs', 'progress', 'where it stands', ...(k.task ? ['--task', k.task] : []), ...more]);
    if (k.overdue) out.push([to, `late:${task}:${k.eta}`, `your progress task ${name} was due at ${clock(k.eta)} and is still open. `
      + `If it's finished, say so: ${again('--done')}. If not, post where it stands with a new time: ${again('--eta', '30m')}.`, task, true]);
    else out.push([to, `quiet:${task}:${k.last}`, `your progress task ${name} has had no post for ${minutes(t - k.last)}. `
      + `Post where it stands (${again()}), or close it: --done if it's finished, --blocked if it's stuck.`, task, true]);
  }
  return out;
}

const DAY = 864e5;
// A session's or subagent's dibs job running or waiting now. A subagent counts only its own
// jobs (they carry its id); a main agent counts any of its session's, or any under its name.
function runningIn(s) {
  const mine = k => x => x.sessionId === k.session && (k.agentId ? x.agentId === k.agentId : true);
  return k => (s.leases || []).some(mine(k)) || (s.queue || []).some(q => q.pid && mine(k)(q)) || (!k.agentId && (s.leases || []).some(l => l.who === k.who));
}
const readNags = () => { try { return JSON.parse(fs.readFileSync(NAGS, 'utf8')); } catch { return {}; } };
// Each nudge is remembered a day, so a watcher restart can't repeat it.
function writeNags(nagged, before, t) {
  for (const [k, at] of Object.entries(nagged)) if (t - at >= NAG_KEEP) delete nagged[k];
  if (JSON.stringify(nagged) !== before) writeWhole(NAGS, JSON.stringify(nagged));
}
// A subagent's open task closed under dibs's name, so the page and phones stop showing it in progress.
function closeTask(k, t) {
  const p = { at: t, who: k.who, ...(k.label && { label: k.label }), session: k.session, agentId: k.agentId, ...(k.project && { project: k.project }),
    ...(k.task && { task: k.task }), state: 'done', by: 'dibs', text: `closed by dibs: its subagent ended with it open (last post at ${clock(k.last)}).` };
  fs.appendFileSync(POSTS, `${JSON.stringify(p)}\n`);
}

// From the throttle watcher (src/cool.mjs), which is always running: no waiter needed.
export async function progressScan(t = now()) {
  try {
    const nagged = readNags();
    const s = peek(), hist = history();
    const running = runningIn(s);
    // At work since its last post: a tool call since then in the last AT_WORK (its transcript), or for
    // a main agent a dibs job run since then in the last AWAY_AFTER (history doesn't say which subagent).
    const { about, workFor } = await import('./about.mjs');
    const toolAt = k => workFor(k.session, k.agentId || 'main')?.tool?.at || 0;
    const working = k => (!k.agentId && hist.some(r => r.who === k.who && r.at > k.last && t - r.at < AWAY_AFTER))
      || (toolAt(k) > k.last && t - toolAt(k) < AT_WORK);
    // Ended: Claude Code marked the subagent finished, or it has no job and no post in AWAY_AFTER.
    const ended = k => !running(k) && (t - k.last >= AWAY_AFTER || about(k.session, k.agentId)?.finished === true);
    const before = JSON.stringify(nagged);
    for (const [to, once, text, task, quiet, close] of progressNoticesIn(readPosts({ since: t - DAY }), t, { nagged, working, ended, running })) {
      if (sent.has(once)) continue;
      sent.add(once);
      if (close) closeTask(close, t);
      // The closing is what matters: it's remembered even when the lead's notice couldn't be left.
      if (notify(to, once, text, { quiet: !!quiet }) || close) nagged[task] = t;
    }
    writeNags(nagged, before, t);
  } catch {}
}

// An agent at work this long on the person's newest prompt, with no progress post and no plan
// since, hears once how to say what it's doing: the person's screens show its plan and posts,
// and without them only "No update for 20 min" (src/picture.mjs). Once per session: told how,
// it knows, and telling it again at every prompt is the nag agents learn to skip.
export const UNSAID_AFTER = 20 * 6e4;
// At work: a tool call this recent.
const AT_WORK = 5 * 6e4;
// [to, once, text, key] for each Claude Code session that should hear it. sessions: sessionFiles()
// still running; workOf(sessionId): its transcript's work (src/about.mjs workFor); posts: the day's;
// running(sessionId): a dibs job of the session's running or waiting, which the person already sees.
export function unsaidNoticesIn(sessions, workOf, posts, t = now(), nagged = {}, running = () => false) {
  const out = [];
  for (const f of sessions) {
    const key = `unsaid:${f.sessionId}`;
    if (nagged[key] || running(f.sessionId)) continue;
    const w = workOf(f.sessionId);
    const from = w?.prompt;
    if (!from || !w.tool?.at || t - w.tool.at > AT_WORK || w.tool.at < from || t - from < UNSAID_AFTER) continue;
    if (w.plan && (w.plan.at || 0) >= from) continue;
    // A post since the prompt, or one still fresh from before it.
    if (posts.some(p => p.session === f.sessionId && !p.agentId && (p.at >= from || t - p.at <= QUIET_AFTER))) continue;
    out.push([{ sessionId: f.sessionId, who: f.name }, `${key}:${from}`, `you've been at work for ${minutes(t - from)} and the person can't see on what: `
      + 'no progress post and no plan since their last message. Post what you\'re doing: dibs progress "..." --task <name> (now, then as it moves).', key]);
  }
  return out;
}

// From the throttle watcher, beside progressScan. Reads transcripts, so it's loaded only here.
export async function unsaidScan(t = now()) {
  try {
    const { workFor } = await import('./about.mjs');
    const nagged = readNags(), before = JSON.stringify(nagged);
    const s = peek();
    const busy = id => (s.leases || []).some(l => l.sessionId === id) || (s.queue || []).some(q => q.pid && q.sessionId === id);
    const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
    const found = unsaidNoticesIn(sessionFiles().filter(f => alive(f.pid)), id => workFor(id, 'main'), readPosts({ since: t - DAY }), t, nagged, busy);
    for (const [to, once, text, key] of found) if (!sent.has(once) && notify(to, once, text, { quiet: true })) { sent.add(once); nagged[key] = t; }
    writeNags(nagged, before, t);
  } catch {}
}

// The same command from the same agent, already waiting or running, started
// by another tool call: almost always a retry after Claude Code moved the
// first call to the background. Running it again would run it twice, so the
// second copy refuses (exit 2) and says where the first one is. A copy from
// the same shell (a script starting several at once) has the same parent and
// isn't a retry; neither is one with a different -m, which is how an agent
// asks for a second copy on purpose. Entries from before 0.0.86 carry no
// parent or folder and never match. Returns { id, text }: the first copy's id and what to say.
export function twinOf(s, o, id, t = now()) {
  const cmd = (o.cmd || []).join(' ');
  const res = [...o.res].sort().join();
  const same = x => x.cmd === cmd && [...x.res].sort().join() === res && (x.purpose || '') === (o.purpose || '')
    && x.cwd === process.cwd() && x.ppid && x.ppid !== callerPid()
    && (id.spid ? x.spid === id.spid && (x.agentId || null) === (o.agentId || null) : !x.spid && x.who === id.who);
  const x = (s.leases || []).find(l => l.kind === 'run' && same(l)) || (s.queue || []).find(q => q.pid && same(q));
  if (!x) return null;
  const running = !!(s.leases || []).includes(x);
  return { id: x.id, text: `you already have this exact command ${running ? `running as #${x.id} (for ${minutes(t - x.start)})` : `waiting in line as #${x.id}`}, `
    + 'from an earlier call. Nothing ran here (exit 2): a second copy would run it twice. That earlier call reports when it ends; '
    + "if it went to the background, wait for its notice instead of running it again. To run a second copy at the same time on purpose, give it a different -m." };
}
