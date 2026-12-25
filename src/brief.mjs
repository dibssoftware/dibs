// What dibs tells the person: what needs them, how their own threads are going, and what got
// finished. The one place that decides it. The page and app.dibs.cc (GET /api/brief), plain dibs in
// their terminal, dibs pending, their phone's notifications (src/push.mjs), the Mac and iPhone apps
// and Claude's own tools (MCP "brief") all read this and nothing else, so they say the same thing.
// On 2026-12-25 each worked it out for itself, and at one moment they said 0, 10, 12, 15 and 132
// things needed the owner. One did.
//
// It's for someone with ten agents and no time to read ten threads (the owner that day: "it's a
// nightmare for anybody who doesn't have incredibly good tracking of what their agents are doing").
// So needs is only what nobody but the person can do, and threads are the agents they started, each
// with the helpers it started folded under it, however deep.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './config.mjs';
import { agentsNow } from './picture.mjs';
import { known } from './alerts.mjs';
import { toPerson } from './about.mjs';
import { threadIds, startedBy } from './starter.mjs';
import { pendingJson } from './talk.mjs';
import { recapNow } from './recap.mjs';
import { machine } from './config.mjs';
import { peek } from './state.mjs';
import { halted } from './schedule.mjs';
import { now, clock, die } from './util.mjs';
import { bold, dim, amber, wrap } from './style.mjs';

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

// What the person put away ("Hide"), by id: gone from every screen, not only the one they were
// looking at. A new question gets a new id, and a full disk a new one each day.
const HIDDEN = path.join(HOME, 'hidden.json'), HIDDEN_KEPT = 300;
const askId = (to, at) => `a${crypto.createHash('sha256').update(`${to}\0${at}`).digest('hex').slice(0, 10)}`;
const diskId = t => `disk-${new Date(t).toLocaleDateString('en-CA')}`;
export const hides = id => /^(a[0-9a-f]{10}|disk-\d{4}-\d\d-\d\d)$/.test(String(id));
const hiddenIds = () => { try { const x = JSON.parse(fs.readFileSync(HIDDEN, 'utf8')); return Array.isArray(x) ? x : []; } catch { return []; } };
export function hide(id) {
  const was = hiddenIds();
  if (was.includes(id)) return false;
  const tmp = `${HIDDEN}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify([...was, id].slice(-HIDDEN_KEPT)));
  fs.renameSync(tmp, HIDDEN);
  return true;
}

// Pure over its inputs, so tests hand them in. said: an agent -> what it told and asked the person
// (toPerson in src/about.mjs). disk: bytes free.
export function briefOf({ t, since = null, agents, ids = new Map(), pending = [], said = () => ({}), alerts = [], done = [], halt = null, disk = null, hidden = [] }) {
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
    // Claude desktop's wrap-up asks in so many words, with its choices.
    const wrap = a.needs.find(n => n.kind === 'ask');
    const ask = wrap ? { all: [{ text: wrap.text, ...(wrap.options?.length && { then: `${wrap.options.join(' or ')}.` }) }], n: 1, at: wrap.at || a.last } : a.needs.length || a._heard > words[i].ask?.at ? null : words[i].ask;
    const live = a.state !== 'ended' && t - last < THREAD_FOR;
    const open = ask && t - ask.at < ASK_FOR && !hidden.includes(askId(a.to, ask.at));
    if (!live && !open) return;
    // Its helpers at work are its work: it's only done when they all are.
    const state = g.state === 'stuck' || g.state === 'working' ? g.state : helpers.working ? 'working' : g.state === 'waiting' || helpers.waiting ? 'waiting' : helpers.stuck ? 'stuck' : g.state;
    threads.push({ to: a.to, name: nameOf(a), state, text: g.text, ...(g.now && { now: true }), at: g.at, last, helpers, ...(open && { ask }),
      // It gets a message now: it's at work or listening. Otherwise not before it works again.
      hears: a.state === 'working' || a.state === 'ready' });
  });
  const strays = agents.filter((a, i) => roots[i] === 'unknown' && a.state !== 'ended').map(helper).sort((x, y) => ORDER[x.state] - ORDER[y.state] || y.at - x.at);

  // A question an agent can take back is the agent's to settle, so it isn't the person's (questions.mjs).
  const needs = pending.filter(p => p.type !== 'question' || p.oneWay || p.needsYou).map(p => ({ kind: p.type, id: p.id, who: p.who, text: p.text, at: p.at, ...(p.questionId != null && { questionId: p.questionId }), options: p.options || null,
    recommend: p.recommend ?? null, why: p.why || null, cantUndo: p.cantUndo ?? null }));
  for (const th of threads.filter(x => x.ask).sort((x, y) => x.ask.at - y.ask.at)) needs.push({ kind: 'ask', id: askId(th.to, th.ask.at), who: th.to, all: th.ask.all, more: th.ask.n - th.ask.all.length, at: th.ask.at,
    hears: th.hears });
  if (halt) needs.push({ kind: 'halt', id: 'halt', who: null, text: 'New work is on hold', at: halt.at || null, until: halt.until || null, by: halt.by || null });
  // Room on the disk is the one thing about the machine that only a person can settle. Free space goes
  // over and under dibs's floor all day on a full disk, so the need stays until there's real room.
  const full = alerts.find(a => a.cause === 'disk' && a.level === 'urgent' && !a.job && !a.dismissed && (!a.resolvedAt || t - a.resolvedAt < HOUR));
  if (full && (disk == null || disk < ROOM) && !hidden.includes(diskId(t))) needs.push({ kind: 'disk', id: diskId(t), who: null, text: 'This computer is almost full', free: disk, short: disk == null ? null : ROOM - disk, at: full.since });
  // dibs itself is broken: a service that keeps dying, a job lost in a crash.
  for (const a of alerts.filter(x => x.cause === 'dibs' && !x.resolvedAt && x.level === 'urgent')) needs.push({ kind: 'dibs', id: a.id, who: null, text: a.title, fix: a.fix || null, at: a.since });

  // The words for what isn't an agent's own, so every screen has the same ones.
  for (const n of needs) if (n.kind === 'disk' || n.kind === 'halt' || n.kind === 'dibs') n.detail = detailOf(n);
  // What the person's own agents finished. A helper's part is its lead's to pass on.
  const theirs = new Set(threads.map(x => x.to));
  const finished = done.filter(d => theirs.has(d.who) && (!since || d.at > since)).sort((a, b) => b.at - a.at).slice(0, FINISHED).map(d => ({ who: d.who, text: upper(d.text || d.task), at: d.at }));
  // Agents another agent started: what they post is for that agent, so it doesn't reach the person's phone.
  const helpers = agents.filter((a, i) => !a.parent && roots[i] !== i).map(a => a.to);
  return { now: t, since, helpers, needs, threads: threads.sort((a, b) => b.at - a.at), strays, finished };
}
const ORDER = { stuck: 1, working: 0, waiting: 2, ready: 3, idle: 3 };

// The brief as it is now. A caller that already has the board or the recap hands its parts in
// (src/web.mjs); since: when this device last looked, or null.
export function briefNow({ t = now(), since = null, ids = threadIds(), alerts = known(t), done = null, halt = halted(peek(), t), disk = machine().diskFree ?? null } = {}) {
  return briefOf({ t, since, hidden: hiddenIds(), agents: agentsNow(t).agents, ids, pending: pendingJson(t).pending, alerts, done: done || recapNow(since || t - 12 * HOUR, t).done, halt, disk,
    said: a => (a._agentId === MAIN && a._session ? toPerson(a._session) : {}) });
}

// ---- In words, for a terminal and for Claude ----

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const STATE = { working: 'Working', waiting: 'Waiting for its turn', stuck: 'Stuck', ready: 'Standing by', idle: 'Done for now' };
export function ago(ms) {
  const m = Math.round(ms / 6e4), h = Math.round(ms / HOUR);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : h < 24 ? `${h} hr ago` : ms < 2 * DAY ? 'yesterday' : `${Math.floor(ms / DAY)} days ago`;
}
const size = b => `${(b / 1024 ** 3).toFixed(1)} GB`;
const word = w => (/^[\w./@#-]+$/.test(w) ? w : `"${w.replace(/["$`\\]/g, '\\$&')}"`);
export const headline = n => (n ? `${plural(n, 'thing')} need${n === 1 ? 's' : ''} you` : 'Nothing needs you');
export function working(b) {
  const n = b.threads.length, on = b.threads.filter(x => x.state !== 'idle' && x.state !== 'ready').length;
  if (!n) return b.strays.length ? '' : 'No agents are working.';
  if (n === 1) return on ? 'Your agent is working.' : 'Your agent is done for now.';
  return !on ? 'Your agents are all done for now.' : on === n ? `Your ${n} agents are working.` : `${on} of your ${n} agents ${on === 1 ? 'is' : 'are'} working.`;
}
export const doing = x => {
  const h = x.helpers, on = h ? h.working + h.waiting + h.stuck : 0;
  return [STATE[x.state], on && `with ${plural(on, 'helper')}`, h?.stuck && x.state !== 'stuck' && `${h.stuck} stuck`].filter(Boolean).join(', ');
};
function detailOf(n) {
  if (n.kind === 'halt') return `${n.until ? `Until ${clock(n.until)}. ` : ''}Agents can't start anything until you lift it.`;
  if (n.kind === 'disk') return `${n.free != null ? `${size(n.free)} left. ` : ''}Free up ${n.short > 0 ? `about ${Math.ceil(n.short / 1024 ** 3)} GB` : 'some space'} so your agents' big jobs don't have to wait.`;
  return n.fix || '';
}
// One need: { title, lines, fix }. fix: the command that settles it, for a terminal.
export function needWords(n, t) {
  const by = n.who ? `${n.who}, ${ago(t - n.at)}` : null;
  if (n.kind === 'ask') return { title: by, lines: [...n.all.map(q => [q.text, q.then].filter(Boolean).join(' ')), ...(n.more ? [`And ${plural(n.more, 'more question')} in its thread.`] : [])],
    fix: n.hears ? `dibs tell ${word(n.who)} "your answer"` : 'Answer in its own thread. It isn\'t running, so it wouldn\'t see a message.' };
  if (n.kind === 'question') return { title: by, lines: [n.text, n.options?.length ? `${n.options.join(' or ')}${n.recommend ? `. It would pick ${n.recommend}` : ''}.` : ''].filter(Boolean), fix: `dibs answer ${n.id} "your answer"` };
  if (n.kind === 'poll') return { title: by, lines: [n.text], fix: `dibs poll vote ${n.id} "your pick"` };
  if (n.kind === 'note') return { title: by, lines: [n.text], fix: `dibs pending clear ${n.id}` };
  return { title: n.text, lines: [n.detail].filter(Boolean), fix: n.kind === 'halt' ? 'dibs halt off' : n.kind === 'disk' ? 'dibs disk' : null };
}

export function briefLines(b) {
  const out = [b.needs.length ? amber(bold(headline(b.needs.length))) : bold(headline(0))];
  const how = working(b);
  if (how) out.push(how);
  b.needs.forEach((n, i) => {
    const w = needWords(n, b.now), pad = '   ';
    out.push('', `${i + 1}. ${bold(w.title)}`, ...w.lines.map(l => wrap(`${pad}${l}`, pad)), ...(w.fix ? [dim(`${pad}${w.fix}`)] : []));
  });
  if (b.threads.length) out.push('', dim('Latest from your agents'));
  for (const x of b.threads) out.push('', `${bold(x.name)}  ${dim(ago(b.now - x.at))}`, ...(x.text ? [wrap(`${x.now ? 'Now: ' : ''}${upper(x.text)}`, '')] : []), dim(doing(x)));
  if (b.strays.length) out.push('', dim(`${plural(b.strays.length, 'other agent')}: dibs agents`));
  if (b.finished.length) out.push('', dim('Finished lately'), ...b.finished.map(f => wrap(`${f.who}: ${f.text}`, '  ')));
  return out;
}

// dibs brief [--json]; plain dibs, for the person at a terminal, prints the same.
export function brief(args) {
  const bad = args.find(a => a !== '--json');
  if (bad) die(`dibs brief takes --json, not ${bad}`);
  const b = briefNow();
  if (args.includes('--json')) { const { helpers, ...rest } = b; return console.log(JSON.stringify(rest, null, 1)); }
  console.log([...briefLines(b), '', dim('Every job: dibs board. What else it can do: dibs help.')].join('\n'));
}
