// dibs recap: what happened while the person was away, in one place. Tasks agents closed, tasks
// they say are stuck, runs that failed and stayed failed, how many finished fine, what agents
// decided without asking, and who left the person notes. The page, the apps and the terminal all
// read this one summary (src/web.mjs serves it as /api/recap), so "while you were away" means the
// same thing everywhere.
//
// Agents read it too: `dibs recap --since 2h` is how a new session learns what the others did.
//
// Without --since, the person's recap starts where their last one ended (recap.json), and an
// agent's covers RECENT. Read without any lock: every source is appended to or read whole.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, loadConfig } from './config.mjs';
import { readEvents } from './events.mjs';
import { read as readPosts, tasks } from './progress.mjs';
import { questionsJson } from './questions.mjs';
import { threadsJson } from './talk.mjs';
import { actor } from './owner.mjs';
import { load as loadItems } from './handoffs.mjs';
import { runProof, proofView } from './proof.mjs';
import { now, dur, clock, die, deadline } from './util.mjs';
import { bold, dim, red } from './style.mjs';

const FILE = path.join(HOME, 'recap.json');
// With no last look on record: about a working day.
const RECENT = 12 * 36e5;
// A last look older than this is a fresh start; a week of recap is a log, not a catch-up.
const LONGEST = 3 * 864e5;
// How many of each list the terminal prints; --json has them all.
const SHOWN = 6;

// What happened between since and t. Pure over its inputs, so tests hand them in. items: the
// work items as stored (src/work.mjs); posts under an item's id (w3) count as that item's.
export function recapOf({ since, t = now(), posts, events, questions, threads, items = [] }) {
  const ks = tasks(posts.filter(p => p.at <= t), t).filter(k => !/^[wh]\d+$/i.test(k.task || ''));
  const name = k => k.task || k.project || 'untitled';
  // Each done thing carries its proof (src/proof.mjs): what dibs checked, or "no proof".
  const done = [
    ...ks.filter(k => k.state === 'done' && k.doneAt > since)
      .map(k => ({ who: k.who, task: name(k), text: k.text, at: k.doneAt, proof: proofView(runProof({ who: k.who, since: k.started, t: k.doneAt, events })) })),
    ...items.filter(x => x.state === 'done' && x.closedAt > since && x.closedAt <= t)
      .map(x => ({ who: x.doneBy || x.taker?.name || 'the person', task: x.title, id: `w${x.id}`, text: x.note || '', at: x.closedAt, proof: proofView(x.proof) })),
  ];
  const stuck = [
    ...ks.filter(k => k.state === 'blocked' && k.last > since).map(k => ({ who: k.who, task: name(k), text: k.text, at: k.last })),
    ...items.filter(x => (x.state === 'open' || x.state === 'taken') && x.blocked && x.blocked.at > since && x.blocked.at <= t)
      .map(x => ({ who: x.taker?.name || x.blocked.by, task: x.title, id: `w${x.id}`, text: x.blocked.why, at: x.blocked.at })),
  ];
  // A run that failed and then passed is fixed: only the ones still failing are news. One stopped
  // by a signal (128 and up: someone's kill, a timeout) was stopped, not failed.
  const ends = events.filter(e => e.kind === 'end' && e.type === 'run' && e.at > since && e.at <= t);
  const lastOf = new Map();
  for (const e of ends) lastOf.set(e.key || `${e.id}`, e);
  const failing = [...lastOf.values()].filter(e => e.code != null && e.code !== 0 && e.code < 128);
  // An agent fixes its own failed runs; one with a deadline (--by) was promised to the person.
  const failed = failing.filter(e => e.due)
    .map(e => ({ who: e.who, what: e.purpose || e.cmd || (e.res || []).join(','), res: e.res || [], code: e.code, at: e.at, due: e.due }));
  const ran = ends.filter(e => e.code === 0).length;
  const decided = questions.filter(q => q.state === 'decided' && (q.answeredAt || q.asked) > since && (q.answeredAt || q.asked) <= t)
    .map(q => ({ who: q.agent || q.who, text: q.text, answer: q.answer, id: q.id, at: q.answeredAt || q.asked }));
  const notes = [];
  for (const th of threads) {
    const n = th.messages.filter(m => m.from === 'agent' && m.kind === 'note' && m.at > since && m.at <= t).length;
    if (n) notes.push({ who: th.to, n, at: th.last });
  }
  const newest = (a, b) => b.at - a.at;
  return {
    since, until: t, done: done.sort(newest), stuck: stuck.sort(newest), failed: failed.sort(newest), failing: failing.length, ran,
    decided: decided.sort(newest), notes: notes.sort(newest),
    empty: !done.length && !stuck.length && !failing.length && !ran && !decided.length && !notes.length,
  };
}

// The recap from what's on disk now.
export function recapNow(since, t = now()) {
  return recapOf({
    since, t,
    posts: readPosts({ since: since - 864e5 }),
    // From a day earlier: a task done since may have passed its suite before.
    events: readEvents(t).filter(e => e.at > since - 864e5),
    items: loadItems().handoffs,
    questions: questionsJson(loadConfig(), t).questions,
    threads: threadsJson(t).threads,
  });
}

// Where a recap starts: the last look, unless there's none or it's too old to catch up from.
export const sinceOf = (seen, t = now()) => Number.isFinite(seen) && seen > 0 && seen < t && t - seen < LONGEST ? seen : t - RECENT;

function lastLook() {
  try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return typeof j.seen === 'number' ? j.seen : null; } catch { return null; }
}
function saveLook(t) {
  const tmp = `${FILE}.${process.pid}`;
  try { fs.writeFileSync(tmp, JSON.stringify({ seen: t })); fs.renameSync(tmp, FILE); } catch {}
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cut = (s, n = 110) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 3)}...` : x; };

export function lines(r, t = now()) {
  const out = [bold(`Since ${clock(r.since)} (${dur(t - r.since)} ago):`)];
  if (r.empty) return [...out, '  Nothing happened: no tasks closed, no runs, no decisions, no notes.'];
  const section = (title, list, line) => {
    if (!list.length) return;
    out.push('', `  ${title}`);
    for (const x of list.slice(0, SHOWN)) out.push(`    ${line(x)}`);
    if (list.length > SHOWN) out.push(dim(`    and ${list.length - SHOWN} more (dibs recap --json)`));
  };
  section(red(`Stuck (${r.stuck.length})`), r.stuck, x => `${x.who}, ${x.task}: ${cut(x.text)}`);
  section(red(`Missed a deadline (${r.failed.length})`), r.failed, x => `${x.who}: ${cut(x.what, 80)} (exit ${x.code}, ${clock(x.at)})`);
  section(bold(`Done (${r.done.length})`), r.done, x => `${x.who}, ${x.id ? `${x.id} ` : ''}${x.task}${x.text ? `: ${cut(x.text)}` : ''} (${x.proof.proved ? x.proof.line : red(x.proof.line)})`);
  section(`Decided without you (${r.decided.length})`, r.decided, x => `#${x.id} ${x.who}: ${cut(x.text, 70)} -> ${x.answer}`);
  if (r.ran || r.failing || r.notes.length) out.push('');
  if (r.ran) out.push(`  ${plural(r.ran, 'run')} finished fine.`);
  if (r.failing) out.push(`  ${plural(r.failing, 'run')} failed and ${r.failing === 1 ? "hasn't" : "haven't"} passed since.`);
  if (r.notes.length) {
    const n = r.notes.reduce((k, x) => k + x.n, 0);
    out.push(`  ${plural(n, 'note')} for you from ${r.notes.slice(0, 3).map(x => x.who).join(', ')}${r.notes.length > 3 ? ` and ${r.notes.length - 3} more` : ''}: dibs threads`);
  }
  return out;
}

export function recap(args) {
  let since = null, json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') json = true;
    else if (a === '--since') {
      const v = args[++i] ?? die('--since needs a value: how long ago (2h, 30m) or a clock time (09:00)');
      const m = String(v).match(/^(\d+(?:\.\d+)?)([mhd])$/);
      if (m) since = now() - parseFloat(m[1]) * { m: 6e4, h: 36e5, d: 864e5 }[m[2]];
      else {
        // A clock time means the last time it was that o'clock, not the next.
        const at = deadline(v);
        if (!at) die(`--since takes how long ago (2h, 30m) or a clock time (09:00), not ${v}`);
        since = at > now() ? at - 864e5 : at;
      }
    } else die(`dibs recap takes --since and --json, not ${a}`);
  }
  const t = now();
  const person = !actor().agent;
  if (since == null) since = sinceOf(person ? lastLook() : null, t);
  const r = recapNow(since, t);
  // The person's next recap starts here. An agent's look, or a --json reader's, moves nothing.
  if (person && !json) saveLook(t);
  if (json) return console.log(JSON.stringify(r));
  console.log(lines(r, t).join('\n'));
}
