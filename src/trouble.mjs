// What's wrong on this computer, said for the person: one entry per cause, and what they could do about it.
// dibs alerts and the board keep the agents' version, one per job with the command to type (src/alerts.mjs).
// On 2026-12-27 the page showed the person that version: seven alerts, five of them one full disk, the
// first line "Free disk is 4.9 GB, and dibs keeps 5.0 GB free, 8.0 GB while the machine swaps".
import { minutes } from './plain.mjs';
import { now } from './util.mjs';

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const size = b => `${(b / 1024 ** 3).toFixed(1)} GB`;
const quoted = s => `"${s}"`;
// Twice dibs's own floor (minDisk, 5 GB): under it, work waits again within the hour.
export const ROOM = 10 * 1024 ** 3;

export const FULL = 'This computer is almost full';
export function fullLine(free) {
  const short = free == null ? 0 : ROOM - free;
  return `${free != null ? `${size(free)} left. ` : ''}Free up ${short > 0 ? `about ${Math.ceil(short / 1024 ** 3)} GB` : 'some space'} so your agents' big jobs don't have to wait.`;
}

// What stops working while each of dibs's services is down (src/service.mjs).
const DOWN = {
  serve: "Your computers can't share work.", worker: "This computer can't take work from your others.", throttle: 'Heavy programs outside dibs can slow this computer down.',
  web: "Your page can't be opened.", relay: "Your phone can't reach this computer.", guard: 'Every step your Claude agents take is a little slower.',
};

const behind = n => (n ? `, and ${plural(n, 'job')} wait${n === 1 ? 's' : ''} behind it` : '');

// The facts src/alerts.mjs noted beside its own words. An alert written by an older dibs has none (its watcher
// can still run after an update, service.mjs renew): what the kinds that come in dozens need is in its id and title.
const factsOf = a => a.facts || (a.id === 'disk' ? { is: 'disk', free: null }
  : /^(wait|failed):/.test(a.id || '') ? { is: a.id.split(':')[0], what: /"(.+)"/.exec(a.title || '')?.[1].trim() || 'A job', on: 'turn' } : null);

// One alert in the person's words: { title, line }. One without facts keeps its own title and fix.
export function inPlainWords(a) {
  const f = factsOf(a);
  if (!f) return { title: a.title, line: a.fix || '' };
  switch (f.is) {
    case 'disk': return { title: FULL, line: fullLine(f.free) };
    case 'hardstop': return { title: 'The disk ran out, so a job is paused', line: `${quoted(f.what)} was writing the most. It goes on by itself once 2 GB is free.` };
    case 'memory': return { title: 'This computer is short on memory', line: f.close ? `Closing ${f.close.name} (${size(f.close.bytes)}) would help the most.` : "Most of it is your agents' own jobs, so it frees up as they finish." };
    case 'cores': return { title: 'This computer needs a restart', line: 'Part of its processor has stopped working, and only a restart brings it back.' };
    case 'idle': return { title: `${a.who}'s job looks stuck`, line: `${quoted(f.what)} hasn't done anything for ${minutes(f.quiet)}${behind(f.behind)}. If ${a.who} has moved on, stop it.` };
    case 'slow': return { title: `${a.who}'s job is taking far longer than usual`, line: `${quoted(f.what)} ${f.how}${behind(f.behind)}.` };
    case 'orphan': return { title: 'A leftover program is still running', line: `${quoted(f.what)} has run for ${plural(f.hours, 'hour')}, and what started it is gone. Any of your agents can end it for you.` };
    case 'lost': return { title: `A job of ${a.who}'s got lost`, line: f.ran ? 'It may have partly run. Have the agent check before it tries again.' : 'It never ran, so the agent can just start it again.' };
    case 'service': return { title: 'Part of dibs has stopped', line: `${DOWN[f.name] || ''} Type dibs on in Terminal to start it again.`.trim() };
    case 'restart': return { title: 'Part of dibs crashed and came back', line: 'It works again. Nothing for you to do.' };
    case 'hook': return { title: 'dibs missed something an agent did', line: `Its check failed ${f.n === 1 ? 'once' : `${f.n} times`} in the last hour, and the agent went on without it.` };
    case 'crash': return { title: 'dibs crashed', line: `${a.who} was using it. That's a mistake in dibs, not in your agent's work.` };
    case 'stuck': return { title: 'dibs is stuck', line: `Program ${f.pid} has held it up for ${minutes(f.held)}, and your agents wait for it. Any of them can end it for you.` };
    case 'settings': return { title: 'Your dibs settings file has a mistake in it', line: `dibs uses the copy from ${f.from} until it's fixed. Any of your agents can fix it.` };
    case 'file': return { title: 'One of dibs\'s files was damaged', line: f.from ? `dibs went back to its copy from ${f.from}. What changed after that is lost.` : 'dibs had no copy of it, so what it held is lost.' };
    default: return { title: a.title, line: a.fix || '' };
  }
}

// What keeps new jobs from starting (machineHold in src/plain.mjs), when no problem on the list says it already.
export function pause(hold, list) {
  const on = !hold || /^the hold on/.test(hold) ? null : /disk/.test(hold) ? 'disk' : /memory|swap/.test(hold) ? 'memory' : 'busy';
  if (!on || list.some(x => x.is === on)) return '';
  return on === 'disk' ? "New jobs wait until there's more room on the disk." : on === 'memory' ? "New jobs wait until there's more memory free." : 'This computer is busy, so new jobs wait until it calms down.';
}

const RANK = { urgent: 0, warn: 1, note: 2 };

// The open alerts as the person's list, worst first. Jobs that wait for the same thing are one entry, and so
// are failed ones. Each: { id, is, level, title, line, since, who?, job?, jobs?: [{ who, what, at }], ids }.
// ids: the alerts under it, for clearing it. A failed one's n: how many that agent has.
export function trouble(alerts = [], t = now()) {
  const out = [], open = alerts.filter(a => !a.resolvedAt && !a.dismissed).map(a => ({ ...a, facts: factsOf(a) }));
  const waits = open.filter(a => a.facts?.is === 'wait'), failed = open.filter(a => a.facts?.is === 'failed');
  const row = a => ({ who: a.who, what: a.facts.what, at: a.since });
  for (const a of open) {
    if (waits.includes(a) || failed.includes(a)) continue;
    const w = inPlainWords(a);
    out.push({ id: a.id, is: a.facts?.is || a.cause, level: a.level, ...w, since: a.since, who: a.who || null, job: a.job ?? null, ids: [a.id] });
  }
  // What a wait is for: the disk or the memory, which have an entry of their own, or its turn.
  for (const on of ['disk', 'memory', 'turn']) {
    const list = waits.filter(a => a.facts.on === on).sort((x, y) => x.since - y.since);
    if (!list.length) continue;
    const jobs = list.map(row), ids = list.map(a => a.id), top = out.find(x => x.is === on);
    if (top) { top.jobs = jobs; top.ids.push(...ids); continue; }
    const one = list.length === 1, long = minutes(t - list[0].since);
    const title = one ? `A job has been waiting ${long}` : `${list.length} jobs have been waiting a long time`;
    const need = one ? 'It needs' : 'They need';
    const line = `${one ? '' : `The longest, ${long}. `}${on === 'disk' ? `${need} more room on this computer's disk.` : on === 'memory' ? `${need} more memory than this computer has free.`
      : one ? 'It starts by itself when its turn comes.' : 'They start by themselves when their turn comes.'}`;
    // Nobody has to do anything about a line that moves, so it's never red.
    out.push({ id: `wait-${on}`, is: 'wait', level: on === 'turn' ? 'warn' : list.some(a => a.level === 'urgent') ? 'urgent' : 'warn', title,
      line, since: list[0].since, who: null, job: null, jobs, ids });
  }
  out.sort((a, b) => RANK[a.level] - RANK[b.level] || b.since - a.since);
  // Failed ones by agent, its latest first: a day of work can hold a hundred (2026-12-27: 193).
  const by = new Map();
  for (const a of failed.sort((x, y) => (y.last ?? y.since) - (x.last ?? x.since))) by.set(a.who, by.has(a.who) ? { ...by.get(a.who), n: by.get(a.who).n + 1 } : { ...row(a), at: a.last ?? a.since, n: 1 });
  if (by.size) out.push({ id: 'failed', is: 'failed', level: 'note', title: `${plural(by.size, 'agent')} ${by.size === 1 ? 'has' : 'have'} failed jobs`, line: 'Theirs to fix. Nothing for you to do.',
    since: Math.min(...failed.map(a => a.since)), who: null, job: null, jobs: [...by.values()], ids: [] });
  return out;
}

