// The person's picture of each agent: what it's for, what it needs from them, what blocks it,
// what it's doing now, its plan, what it finished, and its newest words. Never a command, a pid
// or a tool call: the person reads agents, not processes (2026-11-26: "If I'm looking at my poker
// agent, what's it actually doing?").
//
// Every field is the agent's own words or a fact dibs has, nothing generated: its session title,
// the person's prompt, its dibs progress posts and questions, its plan and wrap-up tool calls and
// newest words in its transcript (src/about.mjs, src/codex.mjs), the -m of its jobs, and what its
// runs meant, parsed from their output (src/outcome.mjs). Each field says which source won (from).
//
// dibs agents [--json] prints it, dibs web serves it as /api/agents, and plain dibs run by the
// person opens with it. One run's details are /api/runs/<id> (runJson).
import fs from 'node:fs';
import { loadConfig } from './config.mjs';
import { peek } from './state.mjs';
import { EVENTS, OLDER, readEvents } from './events.mjs';
import { threadsJson } from './talk.mjs';
import { sessionFiles } from './proc.mjs';
import { read as readPosts, tasks } from './progress.mjs';
import { workFor, about } from './about.mjs';
import { codexWork } from './codex.mjs';
import { firstSentence } from './outcome.mjs';
import { named, minutes, ordinal, doneText, about as aboutTime } from './plain.mjs';
import { progressOf } from './jobprogress.mjs';
import { short } from './files.mjs';
import { now, die } from './util.mjs';
import { bold, dim, wrap } from './style.mjs';

const MIN = 6e4, HOUR = 36e5, DAY = 864e5;
const MAIN = 'main';
// Now is what the agent said it's doing, if it said so this recently.
const NOW_FRESH = 30 * MIN;
// Working this long with nothing said about it: "No update for 20 min".
export const QUIET_AFTER = 20 * MIN;
// At work: a tool call this recent. A session Claude Code calls busy may have stopped hours ago.
const ACTIVE_WITHIN = 5 * MIN;
// Nothing at all for this long reads idle, whatever Claude Code's session file says.
const IDLE_AFTER = 30 * MIN;
// A plan with every item done, untouched this long, is finished, not "5 of 5".
const PLAN_FINISHED = HOUR;
// Results: the last day's, at most this many, newest first.
const RESULTS = 5;
// The event log's tail holds a day of runs on all but the busiest machine (about 300 bytes a run).
const EVENTS_TAIL = 2 * 1024 ** 2;
// Ended agents stay in the list this long after they last did anything.
const ENDED_SHOWN = DAY;
// A run's tool call starts before its lease and ends after it; transcript times are to the millisecond, but clocks drift.
const SLACK = 2000;
// A sentence on a screen: the agent's words, cut.
const SHOWN = 140;
const PROMPT_FOR = 60;

const one = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const cut = (s, n = SHOWN) => { const x = one(s); return x.length > n ? `${x.slice(0, n - 3).trimEnd()}...` : x; };
// One line of what an agent wrote: its first sentence, else its start.
const line = s => firstSentence(s, SHOWN) || cut(s);

// The run ends of the last day, from the event log's tail only, kept until the file changes.
let ends = null;
function recentEnds(t) {
  let st;
  try { st = fs.statSync(EVENTS); } catch { st = null; }
  const sig = st ? `${st.size}:${st.mtimeMs}` : 'none';
  if (ends?.sig === sig && t - ends.at < HOUR) return ends.list;
  const out = [];
  const take = (file, bytes) => {
    let text = '';
    try {
      const size = fs.statSync(file).size, from = Math.max(0, size - bytes);
      const fd = fs.openSync(file, 'r');
      try { const buf = Buffer.alloc(size - from); fs.readSync(fd, buf, 0, buf.length, from); text = buf.toString('utf8'); } finally { fs.closeSync(fd); }
      if (from > 0) text = text.slice(text.indexOf('\n') + 1);
      return { text, whole: from === 0, size };
    } catch { return { text: '', whole: true, size: 0 }; }
  };
  const cur = take(EVENTS, EVENTS_TAIL);
  // The current file started less than a day ago: the day's start is in the one before.
  const parts = [cur.text];
  const firstAt = Number(/^\{"at":(\d+)/.exec(cur.text)?.[1]);
  if (cur.whole && !(firstAt <= t - DAY) && cur.size < EVENTS_TAIL) parts.unshift(take(OLDER, EVENTS_TAIL - cur.size).text);
  for (const text of parts) for (const l of text.split('\n')) {
    if (!l.includes('"kind":"end"')) continue;
    try { const e = JSON.parse(l); if (e.type === 'run' && e.at > t - DAY) out.push(e); } catch {}
  }
  ends = { sig, at: t, list: out };
  return out;
}

const SUBJECT = { test: ['Tests', 'passed', 'failed'], playwright: ['Browser tests', 'passed', 'failed'], 'xcode-build': ['The build', 'worked', 'failed'],
  deploy: ['The deploy', 'worked', 'failed'], sim: ['The simulator run', 'worked', 'failed'], 'sim-own': ['The simulator run', 'worked', 'failed'] };

// The transcript's record of the tool call that ran this job: by the id on dibs run's last line,
// else by time (the call began before the lease and its result came after it ended).
function callOf(e) {
  const w = e.session ? workFor(e.session, e.agentId) : e.codex ? codexWork(e.codex) : null;
  if (!w?.runs?.length) return null;
  const start = e.at - (e.ms || 0);
  return w.runs.find(r => r.ids.includes(e.id))
    || w.runs.findLast(r => !r.ids.length && r.at != null && r.doneAt != null && r.at <= start + SLACK && r.doneAt >= e.at - SLACK) || null;
}

// What one finished run meant, in a sentence: parsed from its output, else the agent's own
// reading of it, else its -m and whether it worked. { text, ok, from }.
export function outcome(e) {
  const call = callOf(e);
  if (call?.outcome) return { ...call.outcome, from: 'output' };
  const ok = e.code === 0;
  if (call?.reading) return { text: call.reading, ok, from: 'said' };
  const res = (e.res || []).map(r => short(r));
  const [what, good, bad] = SUBJECT[res.find(r => SUBJECT[r])] || ['The job', 'worked', 'failed'];
  const subject = e.purpose ? cut(e.purpose, 90) : what;
  // Under a minute in seconds: minutes() rounds up to 1 min, and every quick test run read "passed in 1 min".
  const took = (e.ms || 0) < 59.5e3 ? `${Math.max(1, Math.round((e.ms || 0) / 1000))}s` : minutes(e.ms);
  const verdict = ok ? `${good} in ${took}` : e.code == null ? `ended after ${took}` : e.code >= 128 ? `was stopped after ${took}` : `${bad} after ${took}`;
  return { text: `${subject}${e.purpose ? ':' : ''} ${verdict}`, ok, from: 'plain' };
}

// GET /api/runs/<id>: one run's details, finished or not. null when dibs has no record of it.
export function runJson(id, t = now()) {
  const n = Number(id);
  const s = peek();
  const live = (s.leases || []).find(l => l.id === n) || (s.queue || []).find(q => q.id === n);
  if (live) {
    const running = (s.leases || []).includes(live);
    return { id: n, state: running ? 'running' : 'waiting', outcome: null, ok: null, purpose: live.purpose || null, cmd: live.cmd || null, res: live.res,
      waitedMs: running ? live.waited ?? null : t - (live.enq || t), ranMs: running ? t - live.start : null, code: null, at: running ? live.start : live.enq, who: live.agent || live.who };
  }
  const e = recentEnds(t).findLast(x => x.id === n) || readEvents(t).findLast(x => x.kind === 'end' && x.id === n);
  if (!e) return null;
  const started = e.waited == null ? readEvents(t).findLast(x => x.kind === 'start' && x.id === n) : null;
  const o = e.type === 'run' ? outcome(e) : null;
  return { id: n, state: 'ended', outcome: o?.text || null, ok: o ? o.ok : e.code === 0, from: o?.from || null, purpose: e.purpose || null, cmd: e.cmd || null,
    res: e.res, waitedMs: e.waited ?? started?.ms ?? null, ranMs: e.ms ?? null, code: e.code ?? null, at: e.at, who: e.who };
}

// "Waiting for the simulator, 2nd in line"
function waitText(q, s, cfg) {
  const ahead = (s.queue || []).filter(x => x !== q && x.pid && x.enq < q.enq && x.res.some(r => q.res.includes(r))).length;
  return `Waiting for ${q.res.map(r => named(cfg, r).the).join(' and ')}, ${ordinal(ahead + 1)} in line`;
}
function pausedText(l) {
  const w = (l.pauses || []).filter(p => p.watcher && !p.gone);
  if (w.length) return `Paused: the Mac is low on ${w.some(p => p.disk) ? 'disk' : 'memory'}`;
  return 'Paused to let a more urgent job go first';
}

// The plan as the screens show it: from the newest list the agent wrote, else its progress tasks.
function planOf(work, own, t) {
  if (work?.plan?.items?.length) {
    const items = work.plan.items;
    const done = items.filter(x => x.status === 'done').length;
    return { done, total: items.length, from: work.plan.from, at: work.plan.at, items,
      ...(done === items.length && t - (work.plan.at || 0) > PLAN_FINISHED && { finished: true }) };
  }
  const ks = own.filter(k => k.task && k.state !== 'expired').sort((a, b) => a.started - b.started);
  if (!ks.length) return null;
  const items = ks.map(k => ({ text: cut(k.task, 120), status: k.state === 'done' ? 'done' : 'doing' }));
  return { done: items.filter(x => x.status === 'done').length, total: items.length, from: 'progress', at: Math.max(...ks.map(k => k.last)), items };
}

// How far a running job says it is (src/jobprogress.mjs), to follow what it does: ", 40% done, about 2 hr left".
function jobAlong(l, t) {
  const pr = progressOf(l, t);
  return pr ? `, ${doneText(pr)}${pr.left ? `, ${aboutTime(pr.left)} left` : ''}` : '';
}

function picture(th, ctx, t) {
  const { s, cfg, ks, runs, codexOf } = ctx;
  const main = th.agentId === MAIN;
  const mineL = x => (th.session ? x.sessionId === th.session && (x.agentId || MAIN) === th.agentId : x.who === th.agent && main);
  const leases = (s.leases || []).filter(mineL), waits = (s.queue || []).filter(q => q.pid && mineL(q));
  const own = ks.filter(k => (th.session ? k.session === th.session && (k.agentId || MAIN) === th.agentId : k.who === th.agent && !k.agentId));
  const codex = !th.session && main ? codexOf(th.agent) : null;
  const work = th.session ? workFor(th.session, th.agentId) : codex ? codexWork(codex) : null;
  const ab = th.about || (codex && work ? { project: work.project, branch: work.branch, model: work.model, asked: work.asked } : null) || {};
  const fresh = at => at != null && t - at < NOW_FRESH;
  const prompt = work?.prompt || 0;
  // The wrap-up counts until the person answers it (their next prompt).
  const wrap = work?.wrap && (work.wrap.at || 0) >= prompt ? work.wrap : null;

  const forText = ab.title ? { text: cut(ab.title, 90), from: 'title' } : ab.brief ? { text: cut(ab.brief, 90), from: 'brief' }
    : ab.asked ? { text: cut(ab.asked.split('\n').find(x => x.trim()) || ab.asked, PROMPT_FOR), from: 'prompt' } : { text: th.to, from: 'name' };

  const needs = th.messages.filter(m => m.kind === 'question' && m.state === 'open' && m.oneWay)
    .map(m => ({ kind: 'question', id: String(m.questionId), text: cut(m.needsYou || m.text, 300), options: m.options || null, recommend: m.recommend ?? null, at: m.at }));
  if (wrap?.ask && wrap.options.length) needs.push({ kind: 'ask', text: cut(wrap.ask, 300), options: wrap.options, at: wrap.at, from: 'wrapup' });

  const stuck = own.filter(k => k.state === 'blocked').sort((a, b) => b.last - a.last)[0];
  const paused = leases.find(l => l.pausedAt);
  const blocked = stuck ? { text: line(stuck.text), from: 'progress', since: stuck.last }
    : wrap?.blocked ? { text: line(wrap.ask || wrap.recap || 'Blocked'), from: 'wrapup', since: wrap.at }
    : waits.length ? { text: waitText(waits[0], s, cfg), from: 'line', since: waits[0].enq, job: waits[0].id, ...(waits[0].purpose && { purpose: cut(waits[0].purpose, 120) }) }
    : paused ? { text: pausedText(paused), from: 'paused', since: paused.pausedAt, job: paused.id, ...(paused.purpose && { purpose: cut(paused.purpose, 120) }) }
    : null;

  const plan = planOf(work, own, t);
  const doingItem = work?.plan?.items?.find(x => x.status === 'doing');
  const post = own.filter(k => k.state === 'doing').sort((a, b) => b.last - a.last)[0];
  const said = work?.said && (!work.tool || work.said.order > work.tool.order) ? firstSentence(work.said.text, SHOWN) : null;
  const running = leases.filter(l => l.kind === 'run' || l.kind === 'hold').sort((a, b) => b.start - a.start)[0];
  const nowText = doingItem && fresh(work.plan.at) ? { text: cut(doingItem.active || doingItem.text), from: 'plan', at: work.plan.at }
    : post && fresh(post.last) ? { text: line(post.text), from: 'progress', at: post.last }
    : said && /\.$/.test(said) && fresh(work.said.at) ? { text: said, from: 'said', at: work.said.at }
    : running ? { text: `${running.purpose ? cut(running.purpose) : named(cfg, running.res[0]).doing}${jobAlong(running, t)}`, from: 'job', at: running.start, job: running.id }
    : null;

  const results = [];
  for (const e of runs.filter(e => (th.session ? e.session === th.session && (e.agentId || MAIN) === th.agentId
    : e.codex ? e.codex === codex : !e.session && e.who === th.agent && main))) {
    const o = outcome(e);
    results.push({ text: o.text, ok: o.ok, at: e.at, from: 'run', run: e.id, how: o.from });
  }
  for (const k of own.filter(k => k.state === 'done' && k.doneAt > t - DAY)) results.push({ text: line(k.text), ok: true, at: k.doneAt, from: 'progress' });
  if (work?.plan && t - (work.plan.at || 0) < DAY) for (const x of work.plan.items.filter(x => x.status === 'done').slice(-2)) results.push({ text: cut(x.text), ok: true, at: work.plan.at, from: 'plan' });
  if (work?.wrap?.recap && t - (work.wrap.at || 0) < DAY) results.push({ text: line(work.wrap.recap), ok: !work.wrap.blocked, at: work.wrap.at, from: 'wrapup' });
  if (work?.complete && t - (work.complete.at || 0) < DAY) results.push({ text: line(work.complete.text), ok: true, at: work.complete.at, from: 'codex' });
  for (const m of th.messages.filter(m => m.from === 'agent' && m.kind === 'done' && m.at > t - DAY)) results.push({ text: line(m.summary || m.text), ok: true, at: m.at, from: 'message' });
  const seen = new Set();
  const shown = results.sort((a, b) => b.at - a.at).filter(r => !seen.has(r.text) && seen.add(r.text)).slice(0, RESULTS);

  const note = th.messages.filter(m => m.from === 'agent' && (m.kind === 'note' || m.kind === 'done')).at(-1);
  const latest = note ? { text: line(note.summary || note.text), at: note.at } : null;

  // "Working" by its reach, yet nothing in its transcript or the queue for this long: it stopped and nobody said so.
  const stale = work?.tool?.at && t - Math.max(work.tool.at, work.said?.at || 0, th.last || 0) > IDLE_AFTER && !leases.length && !waits.length;
  const state = !th.alive ? 'ended' : th.reach === 'listening' ? 'ready' : th.reach === 'idle' || stale ? 'idle' : 'working';
  const lastWord = Math.max(prompt, post?.last || 0, work?.plan?.at || 0, work?.said?.at || 0, latest?.at || 0, th.started || 0);
  // Quiet only while it's really at work (a job, or a tool call lately): a session left "working" for hours isn't.
  const busy = state === 'working' && (running || (work?.tool?.at && t - work.tool.at < ACTIVE_WITHIN));
  const quiet = busy && !nowText && !needs.length && !blocked && lastWord && t - lastWord >= QUIET_AFTER ? { since: lastWord } : null;
  const decisions = th.messages.filter(m => m.kind === 'decided' && !m.cleared && m.at > t - DAY).length;
  const last = Math.max(th.last || 0, work?.tool?.at || 0, work?.said?.at || 0, running?.start || 0, post?.last || 0);

  return {
    to: th.to, parent: null, helpers: [],
    for: forText, state, needs, blocked, now: nowText, plan, results: shown, latest, quiet, decisions,
    unread: th.unread || 0, last,
    details: { folder: ab.project || null, branch: ab.branch || null, model: ab.model || null, asked: ab.asked || null, started: ab.started || th.started || null,
      lastStep: ab.now ? { text: ab.now.text, at: ab.now.at } : null, jobs: [...leases, ...waits].map(x => x.id), ...(codex && { app: 'codex' }) },
    _session: th.session, _agentId: th.agentId, _said: work?.said ? { text: line(work.said.text), at: work.said.at } : null, _busy: !!(running || busy),
    // The person's newest message to it through dibs: that answers what it asked too.
    _heard: Math.max(0, ...th.messages.filter(m => m.from === 'person' && !m.by).map(m => m.at)),
  };
}

// Claude Code sessions running now that have no thread yet (they never said anything): they're agents too.
function quietSessions(list) {
  const known = new Set(list.filter(th => th.agentId === MAIN).map(th => th.session).filter(Boolean));
  const names = new Set(list.map(th => th.to));
  const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  return sessionFiles().filter(f => f.name && !known.has(f.sessionId) && !names.has(f.name) && alive(f.pid)).map(f => ({
    agent: f.name, to: f.name, session: f.sessionId, agentId: MAIN, alive: true, reach: f.status === 'idle' ? 'idle' : 'working',
    unread: 0, last: f.updated || f.started || 0, started: f.started, messages: [], about: about(f.sessionId, MAIN, { started: f.started }) || undefined,
  }));
}

// { now, agents: [...] }: every agent, main sessions and their helpers, needs-you first, then by last activity.
export function agentsJson(t = now()) {
  const j = agentsNow(t);
  for (const a of j.agents) for (const k of Object.keys(a)) if (k.startsWith('_')) delete a[k];
  return j;
}

// The same with each one's session and newest words still on it, for src/brief.mjs.
export function agentsNow(t = now()) {
  const cfg = loadConfig();
  const s = peek();
  const posts = readPosts({ since: t - DAY });
  const ks = tasks(posts, t);
  const runs = recentEnds(t);
  // A Codex agent's thread id, from its newest post or run that carries one.
  const codexIds = new Map();
  for (const x of [...posts, ...runs, ...(s.leases || [])]) if (x.codex) codexIds.set(x.who, x.codex);
  const ctx = { s, cfg, ks, runs, codexOf: who => codexIds.get(who) || null };
  const j = threadsJson(t, null, { described: true });
  const list = [...j.threads, ...quietSessions(j.threads)];
  const out = list.map(th => picture(th, ctx, t)).filter(a => a.state !== 'ended' || t - a.last < ENDED_SHOWN);
  // Helpers under their lead: a subagent's thread shares its session.
  const leads = new Map(out.filter(a => a._agentId === MAIN && a._session).map(a => [a._session, a]));
  for (const a of out) {
    if (a._agentId === MAIN || !a._session) continue;
    const lead = leads.get(a._session);
    if (!lead) continue;
    a.parent = lead.to;
    if (a.state !== 'ended') { lead.helpers.push(a.to); lead.unread += a.unread; }
  }
  const urgent = a => (a.needs.length ? 1 : 0);
  return { now: t, agents: out.sort((a, b) => urgent(b) - urgent(a) || b.last - a.last) };
}

// One agent in two lines, for the person's terminal: "Parsing hand histories (3 of 5). Tests pass, 212 of 212, 4 min ago."
export function agentLine(a, t = now()) {
  const plan = a.plan && !a.plan.finished ? ` (${a.plan.done} of ${a.plan.total})` : '';
  const what = a.needs.length ? `Needs you: ${a.needs[0].text}` : a.blocked ? a.blocked.text : a.now ? `${a.now.text.replace(/[.!?]$/, '')}${plan}`
    : a.quiet ? `No update for ${minutes(t - a.quiet.since)}` : a.latest && a.state !== 'working' ? a.latest.text : a.state === 'ready' ? 'Ready for a message' : a.state === 'idle' ? 'Idle' : a.state === 'ended' ? 'Ended' : 'Working';
  const r = a.results[0];
  const ago = r ? (t - r.at < MIN ? 'just now' : `${minutes(t - r.at)} ago`) : '';
  return `${what.replace(/[.!?]$/, '')}.${r ? ` ${r.text.replace(/[.!?]$/, '')}, ${ago}.` : ''}`;
}

// The agents at work, for the top of the person's board: lead agents that haven't ended.
// Each in two lines: its name and what it's for, then what it's doing and its newest result.
const NAME_COLUMN = 18;
export function agentLines(t = now()) {
  let list = [];
  try { list = agentsJson(t).agents.filter(a => !a.parent && a.state !== 'ended'); } catch { return []; }
  const w = Math.min(Math.max(0, ...list.map(a => a.to.length)), NAME_COLUMN) + 2;
  const pad = ' '.repeat(w);
  return list.flatMap(a => [
    a.for.from === 'name' || a.for.text === a.to ? bold(a.to) : `${bold(a.to)}${' '.repeat(Math.max(w - a.to.length, 2))}${a.for.text}`,
    wrap(`${pad}${agentLine(a, t)}`, pad),
  ]);
}

// dibs agents [--json]
export function agents(args) {
  const json = args.includes('--json');
  const bad = args.find(a => a !== '--json');
  if (bad) die(`dibs agents takes --json, not ${bad}`);
  const t = now();
  const j = agentsJson(t);
  if (json) return console.log(JSON.stringify(j, null, 1));
  const live = j.agents.filter(a => !a.parent && a.state !== 'ended');
  if (!live.length) return console.log('No agents at work. They show here once they run something through dibs or say something.');
  console.log(agentLines(t).join('\n'));
  const ended = j.agents.filter(a => !a.parent && a.state === 'ended').length;
  if (ended) console.log(dim(`\n${ended} ended in the last day: dibs agents --json`));
}

