// The person's first screen: what needs them, how their own threads are going, and what got
// finished. For someone with ten agents and no time to read ten threads (the owner, 2026-12-25:
// "it's a nightmare for anybody who doesn't have incredibly good tracking of what their agents
// are doing"). That day the page had 44 agents down its side and "100 things need you" in red;
// 95 of those were failed tests an agent was already on, and the owner had started 3 of the agents.
//
// So: needs is only what nobody but the person can do. threads are the agents they started, each
// with the helpers it started folded under it, however deep. Everything else is on the other views.
//
// dibs web serves it as /api/brief, small enough to be a phone's first paint through the relay.
import { agentsNow } from './picture.mjs';
import { toPerson } from './about.mjs';
import { threadIds, startedBy } from './starter.mjs';
import { pendingJson } from './talk.mjs';
import { now } from './util.mjs';

const HOUR = 36e5, DAY = 24 * HOUR;
// A question left in a thread this long ago has been overtaken.
const ASK_FOR = 2 * DAY;
// A thread nobody touched for this long is off the first screen.
const THREAD_FOR = 12 * HOUR;
const FINISHED = 4;
// Twice dibs's own floor (minDisk, 5 GB): under it, work waits again within the hour.
const ROOM = 10 * 1024 ** 3;
// What a tool call says about itself that tells the person nothing.
const EMPTY_STEP = /^(Running a command|Searching the code|Updating its to-do list|Using ToolSearch)$/;

const MAIN = 'main';
// The name on the person's own list of threads ("Fix the login page") when it reads like one; a name
// made from a folder ("web-app-2e") says nothing, so then what the agent is for.
const nameOf = a => (/\s/.test(a.to) ? a.to : a.for.text);
const upper = s => (s ? s[0].toUpperCase() + s.slice(1) : s);

// One agent: { state, text, now, at }. state: working, waiting (for its turn), stuck, ready (done with
// its turn, and a message wakes it) or idle (done, and one wouldn't). text:
// what it last told the person as it ended a turn, which agents write to be read; what it does in
// between is notes to itself. now: true when the text is instead what it's doing this minute,
// because it hasn't told them anything lately. at: when it said or did that.
const TOLD_FOR = 2 * HOUR;
function going(a, told, t) {
  const stuck = a.blocked && (a.blocked.from === 'progress' || a.blocked.from === 'wrapup');
  const state = stuck ? 'stuck' : a.state === 'working' || a._busy ? 'working' : a.blocked ? 'waiting' : a.state === 'ready' ? 'ready' : 'idle';
  if (stuck) return { state, text: a.blocked.text, at: a.blocked.since };
  const step = a.details?.lastStep;
  const doing = state === 'idle' || state === 'ready' ? null : (a.now && a.now.from !== 'said' ? a.now : null) || (state === 'waiting' && a.blocked.purpose ? { text: a.blocked.purpose, at: a.blocked.since } : null)
    || (step && !EMPTY_STEP.test(step.text) ? step : null);
  if (told && (!doing || t - told.at < TOLD_FOR)) return { state, text: told.text, at: told.at };
  if (doing) return { state, text: doing.text, now: true, at: doing.at || a.last };
  const x = a._said || a.latest || a.results?.[0];
  return { state, text: x?.text || null, at: x?.at || a.last };
}

// Who started each agent, by its place in the list: a subagent's lead, or the agent whose T3 thread
// sent its first prompt. "unknown" when an agent started it and dibs can't say which.
function starters(agents, ids) {
  const byThread = new Map();
  agents.forEach((a, i) => { const id = a._agentId === MAIN && a._session && ids.get(a._session); if (id) byThread.set(id, i); });
  const byName = new Map(agents.map((a, i) => [a.to, i]));
  return agents.map((a, i) => {
    if (a.parent) return byName.get(a.parent) ?? null;
    const id = startedBy(a.details?.asked);
    if (!id) return null;
    const p = byThread.get(id);
    return p == null || p === i ? 'unknown' : p;
  });
}

// Pure over its inputs, so tests hand them in. said: an agent -> what it told and asked the person
// (toPerson in src/about.mjs). disk: bytes free.
export function briefOf({ t, since = null, agents, ids = new Map(), pending = [], said = () => ({}), alerts = [], done = [], halt = null, disk = null }) {
  const by = starters(agents, ids);
  const rootOf = i => {
    const seen = new Set();
    let k = i;
    while (typeof by[k] === 'number' && !seen.has(k)) { seen.add(k); k = by[k]; }
    return by[k] === 'unknown' ? 'unknown' : k;
  };
  const roots = agents.map((_, i) => rootOf(i));

  const threads = [];
  const words = agents.map(a => (a.state === 'ended' && t - a.last > THREAD_FOR ? {} : said(a)));
  const helper = a => ({ to: a.to, name: nameOf(a), ...going(a, words[agents.indexOf(a)].told, t) });
  agents.forEach((a, i) => {
    if (roots[i] !== i) return;
    const mine = agents.filter((_, k) => k !== i && roots[k] === i && agents[k].state !== 'ended').map(helper);
    const g = going(a, words[i].told, t);
    const count = s => mine.filter(h => h.state === s).length;
    const helpers = { total: mine.length, working: count('working'), waiting: count('waiting'), stuck: count('stuck'), idle: count('idle') + count('ready'),
      list: mine.sort((x, y) => ORDER[x.state] - ORDER[y.state] || y.at - x.at) };
    const last = Math.max(a.last || 0, ...agents.filter((_, k) => roots[k] === i && agents[k].state !== 'ended').map(x => x.last || 0));
    const ask = a.needs.length || a._heard > words[i].ask?.at ? null : words[i].ask;
    const live = a.state !== 'ended' && t - last < THREAD_FOR;
    const open = ask && t - ask.at < ASK_FOR;
    if (!live && !open) return;
    // Its helpers at work are its work: it's only done when they all are.
    const state = g.state === 'stuck' || g.state === 'working' ? g.state : helpers.working ? 'working' : g.state === 'waiting' || helpers.waiting ? 'waiting' : helpers.stuck ? 'stuck' : g.state;
    threads.push({ to: a.to, name: nameOf(a), state, text: g.text, ...(g.now && { now: true }), at: g.at, last, helpers, ...(open && { ask }),
      // It gets a message now: it's at work or listening. Otherwise not before it works again.
      hears: a.state === 'working' || a.state === 'ready' });
  });
  const strays = agents.filter((a, i) => roots[i] === 'unknown' && a.state !== 'ended').map(helper).sort((x, y) => ORDER[x.state] - ORDER[y.state] || y.at - x.at);

  const needs = pending.map(p => ({ kind: p.type, id: p.id, who: p.who, text: p.text, at: p.at, ...(p.questionId != null && { questionId: p.questionId }), options: p.options || null,
    recommend: p.recommend ?? null, why: p.why || null, cantUndo: p.cantUndo ?? null }));
  for (const th of threads.filter(x => x.ask).sort((x, y) => x.ask.at - y.ask.at)) needs.push({ kind: 'ask', id: `ask-${th.to}-${th.ask.at}`, who: th.to, all: th.ask.all, more: th.ask.n - th.ask.all.length, at: th.ask.at,
    hears: th.hears });
  if (halt) needs.push({ kind: 'halt', id: 'halt', who: null, text: 'New work is on hold', at: halt.at || null, until: halt.until || null, by: halt.by || null });
  // Room on the disk is the one thing about the machine that only a person can settle. Free space goes
  // over and under dibs's floor all day on a full disk, so the need stays until there's real room.
  const full = alerts.find(a => a.cause === 'disk' && a.level === 'urgent' && !a.job && (!a.resolvedAt || t - a.resolvedAt < HOUR));
  if (full && (disk == null || disk < ROOM)) needs.push({ kind: 'disk', id: 'disk', who: null, text: 'This computer is almost full', free: disk, short: disk == null ? null : ROOM - disk, at: full.since });
  // dibs itself is broken: a service that keeps dying, a job lost in a crash.
  for (const a of alerts.filter(x => x.cause === 'dibs' && !x.resolvedAt && x.level === 'urgent')) needs.push({ kind: 'dibs', id: a.id, who: null, text: a.title, fix: a.fix || null, at: a.since });

  // What the person's own agents finished. A helper's part is its lead's to pass on.
  const theirs = new Set(threads.map(x => x.to));
  const finished = done.filter(d => theirs.has(d.who) && (!since || d.at > since)).sort((a, b) => b.at - a.at).slice(0, FINISHED).map(d => ({ who: d.who, text: upper(d.text || d.task), at: d.at }));
  return { now: t, since, needs, threads: threads.sort((a, b) => b.at - a.at), strays, finished };
}
const ORDER = { stuck: 1, working: 0, waiting: 2, ready: 3, idle: 3 };

// What GET /api/brief answers, from the board and the recap dibs web already has (src/web.mjs).
// since: when this device last looked, or null.
export function briefNow({ t = now(), since = null, ids = threadIds(), alerts = [], done = [], halt = null, disk = null } = {}) {
  return briefOf({ t, since, agents: agentsNow(t).agents, ids, pending: pendingJson(t).pending, alerts, done, halt, disk,
    said: a => (a._agentId === MAIN && a._session ? toPerson(a._session) : {}) });
}
