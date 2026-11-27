// dibs work: shared work items. One item is a piece of work with a title, a goal, an owner
// (claimed by one agent at a time, so two agents never do the same job), the items it waits
// on, the files it touches, who made it, and a log (the progress posts made under its id).
// When it closes, dibs attaches proof it checked itself (src/proof.mjs).
//
// Items live in handoffs.json beside handoffs, as handoffs: a handoff is an item handed to
// someone, and an item is a handoff with more to it. So dibs handoff and an older dibs keep
// reading and writing the same list. Stored states stay the handoff words (open, taken,
// done, cancelled, expired); readers get the item words (open, claimed, blocked, done,
// dropped). Blocked is never stored: it's an explicit note (blocked) or items waited on
// (after) that aren't done, so an older dibs that knows neither sees the item as open.
//
// A progress task (dibs progress --task auth) is an item too, read from its posts: its
// poster owns it, its posts are its log. A post under an item's id (--task w3) is that
// item's log, and --done or --blocked there closes or blocks the item.
import { identity } from './proc.mjs';
import { logChange } from './owner.mjs';
import { whoAmI, send, unreachable, delivery } from './talk.mjs';
import { locked, load, reap, find, idOf as idIn, blockedWhy, freedBy, tellFreed, tryTell, fromName, nameOf, withoutProject, liveOffer, OFFER_FOR, OPEN, TAKEN } from './handoffs.mjs';
import { projectName } from './talk.mjs';
import { pickupOn } from './pickup.mjs';
import { paths, loadConfig } from './config.mjs';
import fs from 'node:fs';
import { gather, runProof, proofView, proofLine } from './proof.mjs';
import { read as readPosts, tasks } from './progress.mjs';
import { readEvents } from './events.mjs';
import { resList, fileRes, clash, isFiles, leases, FILES } from './files.mjs';
import { bold, dim, red, columns } from './style.mjs';
import { die, now, clock, dur } from './util.mjs';
import { minutes } from './plain.mjs';
// When an offer was made, as the board says it: "2 min ago".
const agoMin = (t, at) => (t - at < 6e4 ? 'just now' : `${minutes(t - at)} ago`);

const MAX_TITLE = 200;
const MAX_TEXT = 4000;
// An item waits on at most this many others; more is a plan, and belongs in several items.
const MAX_AFTER = 20;
const MAX_FILES = 32;
// Closed items and finished progress tasks show this long in the list, the board and the page.
const DONE_SHOWN = 12 * 36e5;
// The log keeps this many of an item's latest posts in --json and /api/work.
const LOG_SHOWN = 20;

export const USAGE = `dibs work                                      what's in flight: who has what, what's blocked and why, what's done and its proof
dibs work add "title" [--goal "done when..."] [-m "context"] [--after w2,w5] [--files 'src/auth/**'] [--to <agent>]
              [--project <name>] [--no-pickup]
                                               a piece of work any agent (or the one named) can claim. It's for your
                                               project (dibs project), or the one --project names; --no-pickup: never
                                               offered to an idle agent
dibs work next                                 claim the oldest item you can take (exit 1: none)
dibs work claim <id>                           claim that one; nobody else can while you have it
dibs work done <id> ["what you did"] [--commit <sha>] [--url <url>] [--build <n>]
                                               close it: dibs attaches your last passing run and your commit as proof
dibs work block <id> "why" [--after w7]        it can't go on (waits on w7); dibs work unblock <id> clears it
dibs work back <id> ["why"]                    give it up: open again for any agent
dibs work drop <id> ["why"]                    nobody does it
dibs work show <id> [--json]                   one item: its goal, files, log and proof
dibs work list [--takeable] [--all] [--json]   --takeable: only what you could claim now; --all: closed ones too
dibs work pickup [on|off]                      offer open items to idle agents on their project (off unless turned on)
Post as you go under its id: dibs progress "..." --task w3 (--done there closes it, --blocked blocks it).
dibs handoff and dibs work share one list, with w ids; h3 still means w3.`;

const STATE = { open: 'open', taken: 'claimed', done: 'done', cancelled: 'dropped', expired: 'dropped' };
const wid = x => `w${x.id}`;
const idOf = arg => idIn(arg, 'which item? Its id is the w number: dibs work claim w3. In flight: dibs work list');
const said = r => (r && r.err ? die(r.err, r.code ?? 1) : r);
const refuse = (err, code = 1) => ({ err, code });
const gone = n => refuse(`no work item w${n}. In flight: dibs work list`);
const ago = (t, at) => (t - at < 6e4 ? 'just now' : `${dur(t - at)} ago`);
const one = s => String(s ?? '').replace(/\s+/g, ' ').trim();
// A note as a sentence, so what's said after it doesn't run into it.
const stop = s => (/[.!?]$/.test(s) ? s : `${s}.`);

export async function work(args) {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === 'add') return add(rest);
  if (sub === 'next') return claim(rest, true);
  if (sub === 'claim' || sub === 'take') return claim(rest, false);
  if (sub === 'done') return done(rest);
  if (sub === 'back' || sub === 'drop') return close(rest, sub);
  if (sub === 'block') return block(rest);
  if (sub === 'unblock') return unblock(rest);
  if (sub === 'show') return show(rest);
  if (sub === 'pickup') return pickup(rest);
  if (sub === 'help' || sub === '-h' || sub === '--help') return console.log(USAGE);
  if (!sub || sub === 'list' || sub.startsWith('--')) return list(sub === 'list' ? rest : args);
  die(`dibs work has no "${sub}".\n${USAGE}`);
}

// Flags with values, the rest as words. Unknown flags are a usage error (exit 2).
function flags(args, valued, bare = []) {
  const o = { words: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (valued.includes(a)) o[a.replace(/^-+/, '')] = args[++i] ?? die(`${a} needs a value.\n${USAGE}`);
    else if (bare.includes(a)) o[a.replace(/^-+/, '')] = true;
    else if (a.startsWith('-') && a.length > 1) die(`unknown flag ${a}.\n${USAGE}`);
    else o.words.push(a);
  }
  return o;
}

// The calling agent, as messages reach it, and the name leases and runs carry (identity's who).
function caller(verb, args) {
  const me = whoAmI(verb, args);
  return { me: me && withoutProject(me), name: nameOf(me), who: me?.who || identity().who, project: me?.project || null };
}

// ----- making one -----

function add(args) {
  const o = flags(args, ['--goal', '-m', '--msg', '--after', '--files', '--to', '--project'], ['--json', '--no-pickup']);
  const title = one(o.words.join(' '));
  if (!title) die(`add what? dibs work add "fix the flaky login test" --goal "passes 20 runs in a row" --files 'src/auth/**'\n${USAGE}`);
  if (title.length > MAX_TITLE) die(`a title is one line (under ${MAX_TITLE} characters); put the rest in --goal or -m. Nothing was added.`);
  const goal = (o.goal || '').trim(), context = (o.m || o.msg || '').trim();
  if (goal.length > MAX_TEXT || context.length > MAX_TEXT) die(`keep --goal and -m under ${MAX_TEXT} characters each, or point to a file. Nothing was added.`);
  const after = o.after ? o.after.split(',').filter(Boolean).map(idOf) : [];
  if (after.length > MAX_AFTER) die(`an item waits on at most ${MAX_AFTER} others; split it up. Nothing was added.`);
  // Split at the commas outside braces, then expand each one's braces as dibs hold does.
  const paths = o.files ? resList(o.files).flatMap(p => resList(FILES + p.trim())).map(r => r.slice(FILES.length)).filter(Boolean) : [];
  if (paths.length > MAX_FILES) die(`name at most ${MAX_FILES} paths or globs. Nothing was added.`);
  const files = paths.map(p => fileRes(FILES + p)).filter(Boolean);
  if (o.to) { const no = unreachable(o.to); if (no) die(no, 1); }
  const { me, name, project: own } = caller('work', args);
  if (o.to && me && o.to === name) die("that's you. Claim it yourself after adding it, or leave out --to.");
  const project = o.project != null ? projectName(o.project) : own;
  if (o.project != null && !/^[\w.-]{1,60}$/.test(project)) die('a project name is one word: --project shop-web. Nothing was added.');
  const x = said(locked(s => {
    for (const n of after) if (!find(s, n)) return refuse(`no work item w${n} to wait on. Nothing was added. In flight: dibs work list`);
    const x = { id: ++s.seq, kind: 'work', title, ...(goal && { goal }), ...(context && { context }), from: me, to: o.to || null, state: OPEN, at: now(),
      ...(after.length && { after: [...new Set(after)] }), ...(files.length && { files, paths }), ...(project && { project }), ...(o['no-pickup'] && { pickup: false }) };
    s.handoffs.push(x);
    return { x: { ...x }, why: blockedWhy(s, x) };
  }));
  const it = x.x;
  logChange('work add', { id: wid(it), ...(it.to && { to: it.to }) });
  const later = x.why ? ` It can be claimed once nothing is in its way: it ${x.why}.` : '';
  if (it.to) {
    const r = send(it.to, `Work item ${wid(it)} for you: "${title}"${goal ? `. Done when: ${goal}` : ''}${context ? `. ${context}` : ''}\n`
      + `${x.why ? `It ${x.why}; you hear when it can be claimed.` : `Claim it: dibs work claim ${wid(it)}.`} Post as you go: dibs progress "..." --task ${wid(it)}. Close it: dibs work done ${wid(it)} "what you did".`, 'work', args);
    if (o.json) return console.log(JSON.stringify({ item: viewOf(load(), it) }));
    return console.log(`${wid(it)} is for ${r.to}: ${delivery(r)}${later}`);
  }
  if (o.json) return console.log(JSON.stringify({ item: viewOf(load(), it) }));
  const offered = it.pickup === false || !pickupOn() ? '' : project ? ` Idle agents on ${project} are offered it.` : ' It has no project, so no idle agent is offered it (dibs project <name>, or --project).';
  console.log(`${wid(it)} is open: any agent can claim it (dibs work next).${later}${offered}`);
}

// ----- claiming -----

// Another agent's claimed item or live file lease on files x touches, as a sentence, or null.
export function filesTaken(s, x, mine, live) {
  if (!x.files?.length) return null;
  const hit = fs => fs.some(a => x.files.some(b => clash(a, b)));
  for (const y of s.handoffs) {
    if (y !== x && y.state === TAKEN && y.taker?.name !== mine.name && hit(y.files || [])) return `${y.taker.name} has ${wid(y)}, which touches the same files. Agree who edits what first: dibs tell ${y.taker.name} "..."`;
  }
  for (const l of live) if (l.who !== mine.who && hit(l.res.filter(isFiles))) return `${l.who} holds a file lease on them, so your edits there are refused until it's released`;
  return null;
}
export function liveLeases() { try { return leases(); } catch { return []; } }

function claim(args, next) {
  const o = flags(args, [], ['--json']);
  const mine = caller('work', args);
  const n = next ? null : idOf(o.words[0]);
  const live = liveLeases();
  const r = said(locked(s => {
    if (!next) {
      const x = find(s, n);
      if (!x) return gone(n);
      if (x.state === TAKEN) return refuse(`${wid(x)} is already claimed by ${x.taker.name}${x.taker.name === mine.name ? ' (you)' : ''}.`);
      if (x.state !== OPEN) return refuse(`${wid(x)} is ${STATE[x.state] || x.state}, so there's nothing to claim.`);
      if (x.to && x.to !== mine.name) return refuse(`${wid(x)} is for ${x.to}, not you. If ${x.to} gives it back, any agent can claim it.`);
      const why = blockedWhy(s, x);
      if (why) return refuse(`${wid(x)} can't be claimed yet: it ${why.startsWith('waits') ? why : `is blocked: ${why}`}.`);
      return take(s, x, mine, filesTaken(s, x, mine, live));
    }
    const open = s.handoffs.filter(x => x.state === OPEN && (!x.to || x.to === mine.name));
    const free = open.filter(x => !blockedWhy(s, x) && !filesTaken(s, x, mine, live))
      .sort((a, b) => Number(b.to === mine.name) - Number(a.to === mine.name) || a.id - b.id);
    if (!free.length) {
      const held = open.length ? ` ${open.length} open ${open.length === 1 ? 'item waits' : 'items wait'} on other work or files another agent has: dibs work list` : ' Add one: dibs work add "title"';
      return refuse(`nothing to claim.${held}`);
    }
    return take(s, free[0], mine, null);
  }));
  logChange('work claim', { id: wid(r.x) });
  const x = r.x;
  if (x.from && x.from.name !== mine.name) tryTell(x.from, `${mine.name} claimed your work item ${wid(x)} ("${x.title}"). You hear when it's done.`);
  if (o.json) return console.log(JSON.stringify({ item: viewOf(load(), x) }));
  const out = [`${wid(x)} is yours: "${x.title}"`];
  if (x.goal) out.push(`Done when: ${x.goal}`);
  if (x.context) out.push(x.context);
  if (x.paths?.length) out.push(`Files: ${x.paths.join(', ')}. Keep other agents' edits off them: dibs hold ${x.paths.map(p => `'files:${p}'`).join(',')} --for 2h -m "${wid(x)}"`);
  if (r.warn) out.push(red(`Careful: ${r.warn}.`));
  out.push(`From ${fromName(x)}. Post as you go: dibs progress "..." --task ${wid(x)}. Done: dibs work done ${wid(x)} "what you did" (your last passing dibs run and your commit are its proof). Can't: dibs work back ${wid(x)} "why".`);
  console.log(out.join('\n'));
}

function take(s, x, mine, warn) {
  Object.assign(x, { state: TAKEN, taker: mine.me || { name: mine.name, who: mine.who }, takenAt: now() });
  delete x.offer;
  return { x: { ...x }, warn };
}

// ----- closing -----

function done(args) {
  const o = flags(args, ['--commit', '--url', '--build'], ['--json']);
  const n = idOf(o.words[0]);
  const note = o.words.slice(1).join(' ').trim().slice(0, MAX_TEXT);
  const mine = caller('work', args);
  const r = closeDone(n, mine, note, o);
  if (o.json) return console.log(JSON.stringify({ item: viewOf(load(), r.x) }));
  console.log(`${wid(r.x)} is done, ${proofLine(r.x.proof)}.${r.x.from && r.x.from.name !== mine.name ? ` ${fromName(r.x)} is told.` : ''}`
    + (r.freed.length ? ` Now free to claim: ${r.freed.map(wid).join(', ')}.` : ''));
}

// Close item n as done by mine, with proof gathered before the lock (it reads the event log
// and asks git). An unclaimed item may be closed too: the person marking it done, say.
function closeDone(n, mine, note, o = {}) {
  const before = find(load(), n);
  if (!before) said(gone(n));
  const who = before.taker?.who || before.taker?.name || mine.who;
  const proof = gather({ who, since: before.takenAt || before.at, commit: o.commit, url: o.url, build: o.build });
  const r = said(locked(s => {
    const x = find(s, n);
    if (!x) return gone(n);
    if (x.state !== OPEN && x.state !== TAKEN) return refuse(`${wid(x)} is already ${STATE[x.state] || x.state}.`);
    Object.assign(x, { state: 'done', closedAt: now(), doneBy: mine.name, ...(note && { note }), proof });
    delete x.blocked;
    return { x: { ...x }, freed: freedBy(s, x).map(y => ({ ...y })) };
  }));
  logChange('work done', { id: wid(r.x), proved: proofView(r.x.proof).proved });
  if (r.x.from && r.x.from.name !== mine.name) tryTell(r.x.from, `${mine.name} finished your work item ${wid(r.x)} ("${r.x.title}")${note ? `: ${stop(note)}` : '.'} Done, ${proofLine(r.x.proof)}.`);
  tellFreed(r.freed);
  return r;
}

function close(args, verb) {
  const n = idOf(args[0]);
  const why = args.slice(1).join(' ').trim().slice(0, MAX_TEXT);
  const mine = caller('work', args);
  const r = said(locked(s => {
    const x = find(s, n);
    if (!x) return gone(n);
    if (x.state !== OPEN && x.state !== TAKEN) return refuse(`${wid(x)} is already ${STATE[x.state] || x.state}.`);
    const was = { ...x };
    if (verb === 'drop') Object.assign(x, { state: 'cancelled', closedAt: now(), cancelledBy: mine.name, ...(why && { note: why }) });
    else {
      if (x.state !== TAKEN) return refuse(`nobody has claimed ${wid(x)}, so there's nothing to give back.`);
      (x.returns ||= []).push({ by: mine.name, ...(why && { why }), at: now() });
      Object.assign(x, { state: OPEN, to: null, taker: null, takenAt: null });
      delete x.offer;
    }
    return { x: { ...x }, was };
  }));
  logChange(`work ${verb}`, { id: wid(r.x) });
  const x = r.x, t = `${wid(x)} ("${x.title}")`;
  if (x.from && x.from.name !== mine.name) tryTell(x.from, verb === 'drop' ? `${mine.name} dropped your work item ${t}${why ? `: ${why}` : '.'}`
    : `${mine.name} gave back your work item ${t}${why ? `: ${why}` : ''}. Any agent can claim it now; drop it with dibs work drop ${wid(x)}.`);
  if (verb === 'drop' && r.was.taker && r.was.taker.name !== mine.name) tryTell(r.was.taker, `Work item ${t} was dropped by ${mine.name}: stop working on it.`);
  console.log(verb === 'drop' ? `${wid(x)} is dropped.` : `${wid(x)} is open again, for any agent.`);
}

function block(args) {
  const o = flags(args, ['--after']);
  const n = idOf(o.words[0]);
  const why = o.words.slice(1).join(' ').trim().slice(0, MAX_TEXT);
  const after = o.after ? o.after.split(',').filter(Boolean).map(idOf) : [];
  if (!why && !after.length) die(`say why, or what it waits on: dibs work block w${n} "the staging database is down" (or --after w7)`);
  const mine = caller('work', args);
  const r = said(locked(s => {
    const x = find(s, n);
    if (!x) return gone(n);
    if (x.state !== OPEN && x.state !== TAKEN) return refuse(`${wid(x)} is ${STATE[x.state] || x.state}; only open and claimed items can be blocked.`);
    for (const d of after) {
      if (!find(s, d)) return refuse(`no work item w${d} to wait on. Nothing was changed.`);
      if (d === n || dependsOn(s, d, n)) return refuse(`w${d} already waits on ${wid(x)}, so ${wid(x)} can't wait on it. Nothing was changed.`);
    }
    if (after.length) x.after = [...new Set([...(x.after || []), ...after])].slice(0, MAX_AFTER);
    if (why) x.blocked = { why, by: mine.name, at: now() };
    return { x: { ...x }, why: blockedWhy(s, x) };
  }));
  logChange('work block', { id: wid(r.x) });
  const x = r.x;
  if (x.taker && x.taker.name !== mine.name) tryTell(x.taker, `${mine.name} marked your work item ${wid(x)} ("${x.title}") blocked: ${r.why}.`);
  console.log(`${wid(x)} is blocked: ${r.why}. ${why ? `Clear it: dibs work unblock ${wid(x)}` : 'That clears when what it waits on is done.'}`);
}

// Whether item a waits on b, directly or through others.
function dependsOn(s, a, b, seen = new Set()) {
  if (seen.has(a)) return false;
  seen.add(a);
  const x = find(s, a);
  return !!x && (x.after || []).some(d => d === b || dependsOn(s, d, b, seen));
}

function unblock(args) {
  const n = idOf(args[0]);
  const r = said(locked(s => {
    const x = find(s, n);
    if (!x) return gone(n);
    if (!x.blocked) return refuse(`${wid(x)} has no block on it${blockedWhy(s, x) ? `; it ${blockedWhy(s, x)}, which clears when that's done` : ''}.`);
    delete x.blocked;
    return { x: { ...x }, why: blockedWhy(s, x) };
  }));
  logChange('work unblock', { id: wid(r.x) });
  console.log(`${wid(r.x)} is unblocked${r.why ? `, though it still ${r.why}` : ''}.`);
}

// A progress post under an item's id: --done closes the item with proof, --blocked blocks it,
// and a plain post after a block clears it. Called by dibs progress after the post is down.
export function fromProgress(p) {
  const n = Number(p.task.slice(1));
  const x = find(load(), n);
  if (!x || (x.state !== OPEN && x.state !== TAKEN)) return;
  const mine = { me: null, name: p.who, who: p.who };
  if (p.state === 'done') {
    if (x.state !== TAKEN) return console.error(`${wid(x)} isn't claimed, so the post didn't close it. Claim it (dibs work claim ${wid(x)}) or close it: dibs work done ${wid(x)} "what you did"`);
    const me = caller('progress', []);
    const r = closeDone(n, me, p.text.slice(0, MAX_TEXT));
    return console.log(`${wid(r.x)} is done, ${proofLine(r.x.proof)}.`);
  }
  if (p.state === 'blocked' || x.blocked) {
    locked(s => {
      const y = find(s, n);
      if (!y || (y.state !== OPEN && y.state !== TAKEN)) return;
      if (p.state === 'blocked') y.blocked = { why: p.text.slice(0, MAX_TEXT), by: mine.name, at: p.at };
      else delete y.blocked;
    });
    if (p.state === 'blocked') console.log(`${wid(x)} is marked blocked. A post without --blocked clears it.`);
  }
}

// ----- reading -----

// One stored item as every reader sees it: names, never sessions or pids.
function viewOf(s, x, t = now(), posts = null) {
  const why = x.state === OPEN || x.state === TAKEN ? blockedWhy(s, x) : null;
  return {
    id: wid(x), source: 'item', kind: x.kind || 'handoff', title: x.title, goal: x.goal || null, context: x.context || null,
    state: why ? 'blocked' : STATE[x.state] || x.state, blocked: why,
    owner: x.taker?.name || null, from: fromName(x), to: x.to || null,
    createdAt: x.at, claimedAt: x.takenAt || null, closedAt: x.closedAt || null, doneBy: x.doneBy || x.cancelledBy || null, note: x.note || null,
    after: (x.after || []).map(n => { const d = find(s, n); return { id: `w${n}`, title: d?.title || null, state: d ? STATE[d.state] || d.state : 'done' }; }),
    files: x.paths || [],
    takeable: x.state === OPEN && !why,
    project: x.project || null, pickup: x.pickup !== false,
    offer: liveOffer(x, t) ? { to: x.offer.to, at: x.offer.at } : null,
    proof: x.state === 'done' ? proofView(x.proof) : null,
    ...(posts && { log: logOf(posts, p => p.task === wid(x) || p.task === `h${x.id}`) }),
  };
}

const logOf = (posts, mine) => posts.filter(mine).slice(-LOG_SHOWN).map(p => ({ at: p.at, who: p.who, text: p.text, state: p.state }));

// The same key progress.mjs's tasks() groups posts by.
const taskKey = p => `${p.who}\0${p.agentId || ''}\0${p.task || ''}\0${p.task ? '' : p.project || ''}`;
const ITEM_TASK = /^[wh]\d+$/i;

// Progress tasks as items: open ones, and done ones within DONE_SHOWN (all: every one kept).
function progressItems(posts, events, t, all) {
  const out = [];
  for (const k of tasks(posts, t)) {
    if (k.task && ITEM_TASK.test(k.task)) continue;
    if (!all && (k.state === 'expired' || (k.state === 'done' && t - k.doneAt > DONE_SHOWN))) continue;
    const name = k.task || `untitled, in ${k.project || 'a folder'}`;
    const key = taskKey({ who: k.who, agentId: k.agentId, task: k.task, project: k.project });
    out.push({
      id: `${k.who}/${k.task || k.project || 'untitled'}`, source: 'progress', kind: 'progress', title: name, goal: null, context: null,
      state: { doing: 'claimed', blocked: 'blocked', done: 'done', expired: 'dropped' }[k.state], blocked: k.state === 'blocked' ? k.text : null,
      owner: k.who, from: k.who, to: null, createdAt: k.started, claimedAt: k.started, closedAt: k.doneAt || k.expiredAt || null,
      doneBy: k.state === 'done' ? k.who : null, note: k.state === 'done' ? k.text : null, after: [], files: [], takeable: false,
      eta: k.eta || null, overdue: !!k.overdue, last: k.last,
      proof: k.state === 'done' ? proofView(runProof({ who: k.who, since: k.started, t: k.doneAt, events })) : null,
      log: logOf(posts, p => taskKey(p) === key),
    });
  }
  return out;
}

// Stored items, reaped as the next write would, without the lock or a write.
function stored(t) {
  const s = load();
  reap(s, t);
  return s;
}
const live = (i, t) => i.state !== 'done' && i.state !== 'dropped' ? true : t - (i.closedAt || 0) < DONE_SHOWN;

// The items for the board and the page: stored ones in flight and those closed within
// DONE_SHOWN. Reads handoffs.json only, so the board stays quick.
export function workNow(t = now()) {
  const s = stored(t);
  return s.handoffs.map(x => viewOf(s, x, t)).filter(i => live(i, t));
}

// Everything, for dibs work list --json and /api/work: stored items with their logs, then
// progress tasks. all: closed ones too, as long as they're kept.
export function workJson({ t = now(), all = false } = {}) {
  const s = stored(t);
  const posts = readPosts({ since: t - 864e5 });
  const items = s.handoffs.map(x => viewOf(s, x, t, posts)).filter(i => all || live(i, t));
  const since = posts.reduce((m, p) => Math.min(m, p.at), t - DONE_SHOWN);
  const events = readEvents(t).filter(e => e.at >= since);
  return { at: t, items: [...items, ...progressItems(posts, events, t, all)] };
}

const ORDER = { claimed: 0, blocked: 1, open: 2, done: 3, dropped: 4 };
const line = (i, t) => {
  const what = i.source === 'progress' ? `${i.owner}'s task ${i.title}` : `"${i.title}"`;
  if (i.state === 'claimed') return `${what}  ${i.owner} has it, ${i.source === 'progress' ? `last post ${ago(t, i.last)}` : `since ${ago(t, i.claimedAt)}`}${i.eta ? `, expected by ${clock(i.eta)}` : ''}`;
  if (i.state === 'blocked') return `${what}  ${red('blocked')}${i.owner ? ` (${i.owner} has it)` : ''}: ${one(i.blocked).slice(0, 160)}`;
  if (i.state === 'open') return `${what}  ${i.to ? `for ${i.to}` : 'open for any agent'}${i.offer ? `, offered to ${i.offer.to} ${agoMin(t, i.offer.at)}` : ''}, from ${i.from}`;
  if (i.state === 'done') return `${what}  done by ${i.doneBy || i.owner} ${clock(i.closedAt)}, ${i.proof.proved ? i.proof.line : red(i.proof.line)}`;
  return `${what}  dropped${i.doneBy ? ` by ${i.doneBy}` : ''}${i.note ? `: ${one(i.note).slice(0, 100)}` : ''}`;
};

function list(args) {
  const o = flags(args, [], ['--json', '--all', '--takeable']);
  if (o.words.length) die(`dibs work list takes --takeable, --all and --json, not ${o.words[0]}.\n${USAGE}`);
  const t = now();
  let { items } = workJson({ t, all: o.all });
  if (o.takeable) {
    const mine = caller('work', args);
    items = items.filter(i => i.takeable && (!i.to || i.to === mine.name));
  }
  if (o.json) return console.log(JSON.stringify({ items }, null, 1));
  if (!items.length) return console.log(o.takeable ? 'Nothing you can claim now. Everything in flight: dibs work list' : 'No work items. Add one: dibs work add "title" --goal "done when..."');
  items.sort((a, b) => ORDER[a.state] - ORDER[b.state] || (b.closedAt || 0) - (a.closedAt || 0) || a.createdAt - b.createdAt);
  const flight = items.filter(i => ORDER[i.state] < 3), closed = items.filter(i => ORDER[i.state] >= 3);
  const out = [];
  if (flight.length) out.push(bold(`In flight (${flight.length}):`), ...columns(flight.map(i => [i.source === 'item' ? i.id : '', line(i, t)])));
  if (closed.length) out.push(...(out.length ? [''] : []), dim(o.all ? 'Closed:' : 'Closed lately:'), ...columns(closed.map(i => [i.source === 'item' ? i.id : '', line(i, t)])));
  out.push('', dim('Claim the next one: dibs work next. One item: dibs work show <id>. Everything: dibs work help'));
  console.log(out.join('\n'));
}

function show(args) {
  const o = flags(args, [], ['--json']);
  const n = idOf(o.words[0]);
  const t = now();
  const i = workJson({ t, all: true }).items.find(x => x.id === `w${n}`);
  if (!i) die(`no work item w${n}. In flight: dibs work list`, 1);
  if (o.json) return console.log(JSON.stringify({ item: i }, null, 1));
  const where = i.state === 'done' || i.state === 'dropped' ? (i.doneBy ? ` by ${i.doneBy} ${clock(i.closedAt)}` : '') : i.owner ? `, ${i.owner} has it` : '';
  const out = [bold(`${i.id} "${i.title}"`), `  ${i.state}${where}${i.blocked ? `: ${i.blocked}` : ''}. From ${i.from}${i.to ? `, for ${i.to}` : ''}, ${clock(i.createdAt)}.`];
  if (i.goal) out.push(`  Done when: ${i.goal}`);
  if (i.context) out.push(`  ${i.context}`);
  if (i.after.length) out.push(`  Waits on: ${i.after.map(d => `${d.id} (${d.state})`).join(', ')}`);
  if (i.files.length) out.push(`  Files: ${i.files.join(', ')}`);
  if (i.project || !i.pickup) out.push(`  ${i.project ? `Project: ${i.project}` : 'No project'}${i.pickup ? '' : ', never offered to an idle agent (--no-pickup)'}`);
  if (i.offer) out.push(`  Offered to ${i.offer.to} ${agoMin(t, i.offer.at)}; it goes to the next idle agent if it isn't claimed in ${OFFER_FOR / 6e4} minutes.`);
  if (i.proof) {
    if (i.note) out.push(`  Note: ${i.note}`);
    out.push(`  ${i.state === 'done' ? 'Done' : i.state}, ${i.proof.line}`);
    for (const p of i.proof.items) out.push(dim(`    ${p.kind}${p.checked ? '' : ' (its word)'}: ${p.kind === 'run' ? `${(p.res || []).join(',')} "${p.what || ''}" exit 0 at ${clock(p.at)}` : p.kind === 'commit' ? `${p.sha} "${p.subject}" ${clock(p.at)}` : p.url || p.build}`));
  }
  if (i.log?.length) out.push('  Log:', ...i.log.map(p => `    ${dim(clock(p.at))} ${p.who}${p.state !== 'doing' ? ` [${p.state}]` : ''}: ${one(p.text).slice(0, 300)}`));
  console.log(out.join('\n'));
}

// dibs work pickup [on|off]: whether listening agents with nothing on are offered open items
// (src/pickup.mjs). Off unless someone turns it on; whoever does is on the record.
function pickup(args) {
  const word = args[0];
  if (args.length > 1 || (word && word !== 'on' && word !== 'off')) die('dibs work pickup takes on, off, or nothing to show whether it\'s on.');
  if (word) {
    const was = pickupOn();
    loadConfig();
    const c = JSON.parse(fs.readFileSync(paths.config, 'utf8'));
    c.pickup = word === 'on';
    const tmp = `${paths.config}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n');
    fs.renameSync(tmp, paths.config);
    if (was !== c.pickup) logChange('work pickup', { on: c.pickup });
  }
  console.log(pickupOn()
    ? `Pickup is on: an agent listening with no task open and no item claimed is offered the oldest open item for its project (dibs project). Unclaimed in ${OFFER_FOR / 6e4} minutes, it goes to the next. Turn off: dibs work pickup off`
    : 'Pickup is off: open items wait for an agent to claim them (dibs work next). Turn on: dibs work pickup on');
}

// One line per in-flight item for the plain board (dibs): what, and where it stands.
export const workLine = (i, t = now()) => `${i.id} ${line(i, t)}`;
