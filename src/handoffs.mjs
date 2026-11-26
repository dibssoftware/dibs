// Handing work from one agent to another. A handoff is a task (a title and its context) for a
// named agent or for whichever agent takes it first. The receiver hears it like any message
// (src/talk.mjs), takes it, and finishes it or gives it back; the sender hears when it's taken
// and when it's done, with the receiver's note. Open and taken ones show on the board.
//
// Handoffs keep their own file and lock (handoffs.json), like messages and questions: nothing
// here decides who runs next, so nothing here waits on the state lock. A taken handoff whose
// taker's session is gone goes back to open on the next read, and its sender is told.
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './config.mjs';
import { makeAlive, sessionFiles } from './proc.mjs';
import { actor, logChange } from './owner.mjs';
import { whoAmI, messageTo, send, tellAll, toldLine, unreachable, delivery } from './talk.mjs';
import { underLock, commit } from './lock.mjs';
import { minutes } from './plain.mjs';
import { bold, dim, columns } from './style.mjs';
import { die, now, say, fakeFull } from './util.mjs';
import { gather, proofLine } from './proof.mjs';

const FILE = path.join(HOME, 'handoffs.json');
const LOCK = path.join(HOME, 'handoffs.lock');
// Writes take milliseconds: a live holder past this is stuck on something else, and the caller hears so.
const LOCK_WAIT = 15e3;
// A week, as messages keep: an open handoff nobody took in that time is stale, and a closed one is history.
const KEEP_FOR = 7 * 24 * 36e5;
const KEEP_DONE = 200;
// A title is a line; the context says the rest, as long as a message may be.
const MAX_TITLE = 200;
const MAX_CONTEXT = 4000;
// The list shows this many of the most recently closed.
const RECENT = 5;

const USAGE = `dibs handoff "title" [--to <agent>] [-m "context"]   hand a task over (no --to: whichever agent takes it first)
dibs handoff take <id>                               it's yours now; its sender is told
dibs handoff done <id> ["what you did"]               finished; its sender gets your note
dibs handoff back <id> ["why"]                        you can't: open again for any agent; its sender is told
dibs handoff cancel <id>                              drop it
dibs handoff list [--all] [--json]                    open and taken ones (--all: closed ones too)`;

export const OPEN = 'open', TAKEN = 'taken';

export function locked(fn) {
  let back = [];
  const r = underLock(LOCK, h => {
    const s = load();
    const before = JSON.stringify(s);
    back = reap(s);
    const out = fn(s);
    if (JSON.stringify(s) !== before) commit(h, FILE, JSON.stringify(s, null, 1), { fake: () => fakeFull('state') });
    return out;
  }, { wait: LOCK_WAIT, files: [FILE] });
  if (!r) die(`${LOCK} is held by a dibs that's still running, and stayed held for ${LOCK_WAIT / 1000}s. Nothing was changed: run the same command again.`, 75);
  // Told after the lock: a message takes the messages lock.
  for (const x of back) if (x.from) tryTell(x.from, `Your handoff ${hid(x)} ("${x.title}") is open again: ${x.gone} took it, and its session ended before it was done.`);
  return r.out;
}

// Writes are renames, so reading without the lock always sees a whole file.
export function load() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') say(`${FILE} was unreadable (${e.message}); starting with no handoffs.`);
  }
  s.seq ||= 0; s.handoffs ||= [];
  return s;
}

// A taken handoff goes back to open once its taker's Claude Code session is gone (a resumed
// session runs under a new pid, so its session's live process counts too). Open ones expire after
// KEEP_FOR; closed ones stay that long for the list. Returns the ones it opened again.
export function reap(s, t = now()) {
  // A taker outside Claude Code with no process on record can't be checked: it keeps its handoff.
  const taken = s.handoffs.filter(x => x.state === TAKEN && (x.taker?.spid || x.taker?.session));
  const back = [];
  if (taken.length) {
    const files = sessionFiles();
    const up = makeAlive([...taken.map(x => x.taker.spid), ...files.map(f => f.pid)].filter(Boolean));
    const live = new Set(files.filter(f => up(f.pid)).map(f => f.sessionId));
    for (const x of taken) {
      if ((x.taker.spid && up(x.taker.spid, x.taker.sstart)) || (x.taker.session && live.has(x.taker.session))) continue;
      (x.returns ||= []).push({ by: x.taker.name, why: 'its session ended', at: t });
      back.push({ ...x, gone: x.taker.name });
      Object.assign(x, { state: OPEN, taker: null, takenAt: null });
    }
  }
  for (const x of s.handoffs) if (x.state === OPEN && t - x.at > KEEP_FOR) Object.assign(x, { state: 'expired', closedAt: t });
  const closed = s.handoffs.filter(x => x.state !== OPEN && x.state !== TAKEN && t - (x.closedAt || x.at) < KEEP_FOR).slice(-KEEP_DONE);
  s.handoffs = s.handoffs.filter(x => x.state === OPEN || x.state === TAKEN || closed.includes(x));
  return back;
}

const hid = x => `h${x.id}`;
export const fromName = x => x.from?.name || 'the person';
export const nameOf = me => me?.name || actor().name;
// A message to an agent about its handoff. Best effort: the handoff changed whether or not it lands.
export function tryTell(to, text) { try { messageTo(to, text); } catch {} }

// The items x waits on (dibs work add --after) that aren't done yet. One no longer kept was
// closed over a week ago, so it waits on nothing. A dropped one still blocks: the person or
// an agent decides whether the work goes ahead without it.
export const waitingOn = (s, x) => (x.after || []).map(n => find(s, n)).filter(d => d && d.state !== 'done');
// Why x can't be taken now, or null: it says it's blocked, or it waits on another item.
export function blockedWhy(s, x) {
  if (x.blocked) return x.blocked.why || `blocked by ${x.blocked.by}`;
  const w = waitingOn(s, x);
  if (!w.length) return null;
  return `waits on ${w.map(d => `w${d.id} ("${d.title}", ${d.state === TAKEN ? `${d.taker.name} has it` : d.state === OPEN ? 'not claimed yet' : d.state})`).join(', ')}`;
}
// Items an item's being done lets go: those waiting on it with nothing else in their way.
export const freedBy = (s, x) => s.handoffs.filter(y => y.state === OPEN && (y.after || []).includes(x.id) && !blockedWhy(s, y));

// The handoff an id names (h3, or 3). A refusal is returned, not said, so it's said after the lock.
const refuse = (err, code = 1) => ({ err, code });
// h3 and w3 name the same item: dibs handoff and dibs work share one list.
export const idOf = (arg, how = 'which handoff? Its id is the h number: dibs handoff take h3. Open ones: dibs handoff list') => {
  const n = Number(String(arg ?? '').replace(/^[hw]/i, ''));
  return arg && Number.isInteger(n) && n > 0 ? n : die(how);
};
export const find = (s, n) => s.handoffs.find(x => x.id === n);
const gone = n => refuse(`no handoff h${n}. Open ones: dibs handoff list`);
const said = r => (r.err ? die(r.err, r.code) : r);

export function handoff(args) {
  const sub = args[0];
  if (sub === 'take') return take(args);
  if (sub === 'done') return finish(args, 'done');
  if (sub === 'back') return finish(args, 'back');
  if (sub === 'cancel') return finish(args, 'cancel');
  if (sub === 'list' || !args.length || (args.every(a => a.startsWith('--')) && args.length <= 2)) return list(args.filter(a => a !== 'list'));
  if (sub === 'help' || sub === '-h' || sub === '--help') return console.log(USAGE);
  return create(args);
}

function create(args) {
  const o = { words: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], next = () => args[++i] ?? die(`${a} needs a value.\n${USAGE}`);
    if (a === '--to') o.to = next();
    else if (a === '-m' || a === '--msg') o.context = next().trim();
    else if (a === '--json') o.json = true;
    else if (a.startsWith('-')) die(`unknown flag ${a}.\n${USAGE}`);
    else o.words.push(a);
  }
  const title = o.words.join(' ').trim();
  if (!title) die(`hand over what? dibs handoff "fix the flaky login test" -m "fails 1 in 5 on CI; logs in /tmp/ci"\n${USAGE}`);
  if (title.length > MAX_TITLE) die(`a title is one line (under ${MAX_TITLE} characters); put the rest in -m "...". Nothing was handed over.`);
  if ((o.context || '').length > MAX_CONTEXT) die(`the context is ${o.context.length} characters; keep it under ${MAX_CONTEXT}, or point to a file. Nothing was handed over.`);
  if (o.to) { const no = unreachable(o.to); if (no) die(no, 1); }
  const from = whoAmI('handoff', args);
  if (o.to && from && o.to === from.name) die("that's you. Hand it to another agent, or leave out --to for whichever takes it first.");
  const x = locked(s => {
    const x = { id: ++s.seq, title, ...(o.context && { context: o.context }), from, to: o.to || null, state: OPEN, at: now() };
    s.handoffs.push(x);
    return { ...x };
  });
  logChange('handoff', { id: hid(x), ...(x.to && { to: x.to }) });
  const how = `When it's done: dibs handoff done ${hid(x)} "what you did". If you can't: dibs handoff back ${hid(x)} "why".`;
  const what = `"${title}"${x.context ? `. ${x.context}` : ''}`;
  if (x.to) {
    const r = send(x.to, `Handoff ${hid(x)} for you: ${what}\nTake it: dibs handoff take ${hid(x)}. ${how}`, 'handoff', args);
    if (o.json) return console.log(JSON.stringify({ handoff: shown(x), to: r.to }));
    const d = delivery(r);
    return console.log(`${hid(x)} is handed to ${r.to}${d.startsWith('but ') ? ', ' : ': '}${d} You hear when it's taken and when it's done.`);
  }
  const told = tellAll(`Handoff ${hid(x)}, for whichever agent takes it first: ${what}\nTake it if you can: dibs handoff take ${hid(x)} (the first to take it gets it). ${how}`, 'handoff', args);
  if (o.json) return console.log(JSON.stringify({ handoff: shown(x), told }));
  console.log(`${hid(x)} is open for whichever agent takes it first. ${told.length ? toldLine(told) : 'No agent is running here now; it waits on the board.'} You hear when it's taken and when it's done.`);
}

function take(args) {
  const me = whoAmI('handoff', args);
  const name = nameOf(me);
  const n = idOf(args[1]);
  const x = said(locked(s => {
    const x = find(s, n);
    if (!x) return gone(n);
    if (x.state === TAKEN) return refuse(`${hid(x)} is already taken by ${x.taker.name}${x.taker.name === name ? ' (you)' : ''}.`);
    if (x.state !== OPEN) return refuse(`${hid(x)} is ${x.state}, so there's nothing to take.`);
    if (x.to && x.to !== name) return refuse(`${hid(x)} is handed to ${x.to}, not you. If ${x.to} gives it back, it's open to anyone.`);
    const why = blockedWhy(s, x);
    if (why) return refuse(`${hid(x)} can't be taken yet: ${why}.`);
    Object.assign(x, { state: TAKEN, taker: me || { name }, takenAt: now() });
    return { ...x };
  }));
  logChange('handoff take', { id: hid(x) });
  if (x.from) tryTell(x.from, `${name} took your handoff ${hid(x)} ("${x.title}"). You hear when it's done.`);
  console.log(`${hid(x)} is yours: "${x.title}"${x.context ? `\n${x.context}` : ''}\nFrom ${fromName(x)}, who hears when you're done.`
    + ` When it's done: dibs handoff done ${hid(x)} "what you did". If you can't: dibs handoff back ${hid(x)} "why".`);
}

// done, back and cancel: anyone may, as with any job, and the sender hears who did it.
function finish(args, verb) {
  const me = whoAmI('handoff', args);
  const name = nameOf(me);
  const note = args.slice(2).join(' ').trim().slice(0, MAX_CONTEXT);
  const n = idOf(args[1]);
  // Gathered before the lock: it reads the event log and asks git.
  const before = verb === 'done' ? find(load(), n) : null;
  const proof = before?.taker ? gather({ who: before.taker.who || before.taker.name, since: before.takenAt || before.at }) : null;
  let freed = [];
  const x = said(locked(s => {
    const x = find(s, n);
    if (!x) return gone(n);
    if (x.state !== OPEN && x.state !== TAKEN) return refuse(`${hid(x)} is already ${x.state}.`);
    if (verb === 'done' && x.state !== TAKEN) return refuse(`nobody has taken ${hid(x)} yet. Take it first: dibs handoff take ${hid(x)}`);
    const was = { ...x };
    if (verb === 'done') {
      Object.assign(x, { state: 'done', closedAt: now(), doneBy: name, ...(note && { note }), ...(proof && { proof }) });
      freed = freedBy(s, x).map(y => ({ ...y }));
    }
    else if (verb === 'cancel') Object.assign(x, { state: 'cancelled', closedAt: now(), cancelledBy: name });
    else {
      // Given back, it's open to anyone: the one it was handed to can't do it.
      (x.returns ||= []).push({ by: name, ...(note && { why: note }), at: now() });
      Object.assign(x, { state: OPEN, to: null, taker: null, takenAt: null });
    }
    return { x: { ...x }, was };
  }));
  logChange(`handoff ${verb}`, { id: hid(x.x) });
  const h = x.x, t = `${hid(h)} ("${h.title}")`;
  const mine = me && h.from && me.session === h.from.session && me.agentId === h.from.agentId;
  if (verb === 'done') {
    if (h.from && !mine) tryTell(h.from, `${name} finished your handoff ${t}.${note ? ` Their note: ${/[.!?]$/.test(note) ? note : `${note}.`}` : ''} Done, ${proofLine(h.proof)}.`);
    tellFreed(freed);
    return console.log(`${hid(h)} is done.${h.from ? ` ${fromName(h)} gets your note.` : ''}`);
  }
  if (verb === 'back') {
    if (h.from && !mine) tryTell(h.from, `${name} gave back your handoff ${t}${note ? `: ${note}` : ''}. It's open to any agent now; drop it with dibs handoff cancel ${hid(h)}.`);
    return console.log(`${hid(h)} is open again, for any agent.${h.from ? ` ${fromName(h)} is told.` : ''}`);
  }
  if (x.was.taker && x.was.taker.session && !(me && me.session === x.was.taker.session && me.agentId === x.was.taker.agentId))
    tryTell(x.was.taker, `Handoff ${t} was cancelled by ${name}: stop working on it.`);
  console.log(`${hid(h)} is cancelled.`);
}

// Agents an item was handed to hear when the last thing it waited on is done.
export function tellFreed(items) {
  for (const y of items) {
    if (!y.to || unreachable(y.to)) continue;
    try { send(y.to, `Work item w${y.id} ("${y.title}") for you can be claimed now: what it waited on is done. Claim it: dibs work claim w${y.id}`, 'work', []); } catch {}
  }
}

// What the board, the page and --json show of one: names, never sessions or pids.
const shown = x => ({ id: hid(x), title: x.title, context: x.context || null, from: fromName(x), to: x.to || null, state: x.state, at: x.at,
  taker: x.taker?.name || null, takenAt: x.takenAt || null, closedAt: x.closedAt || null, note: x.note || null, ...(x.kind && { kind: x.kind }) });

// Open and taken handoffs, oldest first, for the board. Read without the lock; the reaping isn't saved.
export function handoffsNow(t = now()) {
  if (!fs.existsSync(FILE)) return [];
  const s = load();
  reap(s, t);
  return s.handoffs.filter(x => x.state === OPEN || x.state === TAKEN).map(shown);
}

// One line for the board: what it is and where it stands.
export const handoffLine = (x, t = now()) => `${x.id} "${x.title}" from ${x.from}, `
  + (x.state === TAKEN ? `taken by ${x.taker} ${t - x.takenAt < 6e4 ? 'just now' : `${minutes(t - x.takenAt)} ago`}`
    : x.to ? `for ${x.to}, not taken yet` : 'open for any agent');

function list(args) {
  const json = args.includes('--json'), all = args.includes('--all');
  const bad = args.find(a => a !== '--json' && a !== '--all');
  if (bad) die(`unknown ${bad}.\n${USAGE}`);
  const t = now();
  const s = locked(x => x);
  const live = s.handoffs.filter(x => x.state === OPEN || x.state === TAKEN);
  const closed = s.handoffs.filter(x => !live.includes(x)).sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0));
  if (json) return console.log(JSON.stringify({ handoffs: [...live, ...(all ? closed : [])].map(shown) }, null, 1));
  if (!live.length && !closed.length) return console.log(`No handoffs. Hand a task to another agent: dibs handoff "title" --to <agent> -m "context"`);
  const out = [bold(live.length ? `${live.length} open or taken:` : 'Nothing open.')];
  out.push(...columns(live.map(x => [hid(x), handoffLine(shown(x), t).replace(/^h\d+ /, '')])));
  const old = all ? closed : closed.slice(0, RECENT);
  if (old.length) {
    out.push('', dim(all ? 'Closed:' : 'Closed lately:'));
    out.push(...columns(old.map(x => [hid(x), dim(`"${x.title}" ${x.state}${x.doneBy ? ` by ${x.doneBy}` : x.cancelledBy ? ` by ${x.cancelledBy}` : ''}${x.note ? `: ${x.note}` : ''}`)])));
  }
  out.push('', dim('Take one: dibs handoff take <id>. Everything: dibs handoff help'));
  console.log(out.join('\n'));
}
