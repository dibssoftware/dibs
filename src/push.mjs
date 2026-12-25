// Notifications on the person's phone (the dibs iPhone app) when something reaches them: a
// question only they can answer (--one-way or --needs-you), a note or reply an agent leaves them,
// a handoff no agent took, work an agent left unfinished when its session ended, a hold on new jobs
// an agent put on, a task an agent finished or says it's stuck on, spend past 80% of a cap
// (src/spend.mjs), and the few things dibs saw an agent ship (src/trail.mjs): a merge into main, a
// version tag or release, a build uploaded to App Store Connect, a package published. The relay
// connector (src/relay.mjs) runs this once a second and sends what it finds to
// the relay, which hands it to Apple.
//
// Neither the relay nor Apple reads a word of it. Each phone that asked for notifications gave this
// Mac, over its end-to-end encrypted session, its APNs token and a 32-byte push key it made (kept
// on the device record, src/relay.mjs registerPush). What a notification says is sealed under that
// key (sealPush); Apple carries the box beside a fixed "Something needs you", and the phone's
// notification extension opens the box and shows the real words in its place.
//
// Ten notes in a row buzz once: what's new is gathered until nothing new has come for QUIET, or
// for MAX_HOLD at most, and a phone hears from this Mac at most once per GAP. Outside the person's
// hours (dibs hours) only urgent questions go out; the rest wait for the morning, as questions do,
// and go then if they still need the person.
//
// The attention budget (dibs attention, config.json "attention") caps how many notifications go out
// an hour. Past it only urgent questions go; the rest stay gathered for the batch that goes once the
// hour has room again, and what the person deals with on the Mac meanwhile never buzzes at all (the
// recap has it).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { briefNow } from './brief.mjs';
import { HOME, paths, loadConfig } from './config.mjs';
import { questionsJson, offHours, attention } from './questions.mjs';
import { readRules, describeRule } from './rules.mjs';
import { threadsJson } from './talk.mjs';
import { handoffsNow } from './handoffs.mjs';
import { sweepSoon } from './carry.mjs';
import { read as readPosts, tasks, FILE as PROGRESS } from './progress.mjs';
import { trailNow } from './trail.mjs';
import { TRAIL } from './trailnote.mjs';
import { peek } from './state.mjs';
import { halted, haltUntil } from './schedule.mjs';
import { readPeople, several, hoursCfg, byDevice } from './people.mjs';
import { capsNear, money } from './spend.mjs';
import { now } from './util.mjs';

// What's been sent (or was there before notifications were on): keys of things that still exist.
const FILE = path.join(HOME, 'push.json');
// Nothing new for this long: send what's gathered.
const QUIET = 5e3;
// Something has waited this long: send it even if more keeps coming.
const MAX_HOLD = 30e3;
// A phone hears from this Mac at most this often; what comes meanwhile goes in the next one.
const GAP = 30e3;
// The attention budget counts notifications over this window.
const HOUR = 36e5;
// An open handoff no agent has taken in this long is the person's to sort out.
const HANDOFF_WAIT = 10 * 60e3;
// A task closed or marked stuck longer ago than this is old news by the time the phone could hear
// of it (notifications were off, or the connector was down): the recap has it instead.
const TASK_NEWS = 2 * 36e5;
// Lines a notification about several things lists; the rest is "and 3 more".
const LINES = 4;
const LINE_MAX = 90;
const TITLE_MAX = 80;
const BODY_MAX = 600;
// The sealed JSON is padded to one of these sizes, so its length says little about the words.
const PADS = [512, 1024, 2048];
const AAD = 'dibs-push-v1';

const b64u = b => Buffer.from(b).toString('base64url');
const cut = (s, n) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 3)}...` : x; };

// A collapsed notification shows about this much of its body. A question longer than that is cut
// before its ask, which an agent writing in its own words puts last ("...hard cap $250. Yes or no?"):
// w2, Yes and No under a question nobody could see. So a long question's body leads with the ask.
const ASK_FIRST = 150;
const ASK_TAGS = new Set(['yes or no?', 'yes or no.', 'yes or no', '(yes/no)', 'y/n?']);
// Shorter than this, a last sentence ("Ship it?") doesn't stand alone.
const ASK_ALONE = 24;
// A last paragraph up to this long is the ask whole: about four lines on a phone.
const ASK_PARAGRAPH = 320;

// { context, ask }: a text's last paragraph when that's short, else its last sentence (the one
// before too when the last is a "Yes or no?" tag or too short to stand alone), and what comes before it. The phone and Mac apps split the same way
// (app/Dibs/Models/Ask.swift).
export function askOf(text) {
  const plain = String(text ?? '').replace(/\*\*|`/g, '');
  const sentences = [];
  let start = 0;
  for (let i = 0; i < plain.length; i++) {
    const c = plain[i];
    if (c === '\n' || ('.!?'.includes(c) && (i + 1 === plain.length || /\s/.test(plain[i + 1])))) {
      const t = plain.slice(start, i + 1).trim();
      if (t) sentences.push({ start, text: t });
      start = i + 1;
    }
  }
  const rest = plain.slice(start).trim();
  if (rest) sentences.push({ start, text: rest });
  if (!sentences.length) return { context: '', ask: plain.trim() };
  // A short last paragraph is the ask whole, less a "Yes or no?" tag at its end.
  const para = plain.trimEnd().lastIndexOf('\n\n');
  const mine = sentences.filter(x => x.start >= (para < 0 ? 0 : para + 2));
  if (mine.length > 1 && ASK_TAGS.has(mine.at(-1).text.toLowerCase())) mine.pop();
  const whole = mine.map(x => x.text).join(' ');
  if (mine.length && whole.length <= ASK_PARAGRAPH) return { context: plain.slice(0, mine[0].start).trim(), ask: whole };
  let last = sentences.pop();
  if (ASK_TAGS.has(last.text.toLowerCase()) && sentences.length) last = sentences.pop();
  if (last.text.length < ASK_ALONE && sentences.length && !sentences.at(-1).text.endsWith(':')) {
    const before = sentences.pop();
    last = { start: before.start, text: `${before.text} ${last.text}` };
  }
  return { context: plain.slice(0, last.start).trim(), ask: last.text };
}

// A question's body: as written when it's short, else its ask first, then what came before it.
const askBody = (text, n) => {
  const x = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (x.length <= ASK_FIRST) return cut(x, n);
  const { context, ask } = askOf(text);
  const first = cut(ask, n);
  return context && first.length < n - 10 ? `${first}\n${cut(context, n - first.length - 1)}` : first;
};
const ASKING = new Set(['question', 'needs']);

// AES-256-GCM under the phone's push key, the machine and device ids as associated data, so a box
// opens only on the phone it was sealed for, as from this Mac. iv (12) || ciphertext || tag (16).
export function sealPush(key, mid, did, obj) {
  let j = JSON.stringify(obj);
  const size = PADS.find(p => Buffer.byteLength(j) <= p);
  if (!size) return null;
  j += ' '.repeat(size - Buffer.byteLength(j));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(`${AAD} ${mid} ${did}`));
  return b64u(Buffer.concat([iv, c.update(j), c.final(), c.getAuthTag()]));
}
export function openPush(key, mid, did, box) {
  const b = Buffer.from(box, 'base64url');
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAAD(Buffer.from(`${AAD} ${mid} ${did}`));
  d.setAuthTag(b.subarray(b.length - 16));
  return JSON.parse(Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8'));
}

// Everything that could reach the person now, each with a key that stays the same while it exists.
// held: outside their hours, so it waits. Read without any lock, as the page reads them.
// With two or more people, each item names the person it's for (for), the owner of the agent it's
// about, and waits for that person's own hours; one with no for is everyone's.
export function gather(cfg = loadConfig(), t = now(), p = readPeople(), b = briefFor(t)) {
  const out = [];
  // What an agent posts for the agent that started it is that one's to read, not the person's.
  const inner = new Set(b.helpers);
  const many = several(p);
  const off = offHours(cfg, t);
  const offFor = who => (many && who ? offHours(hoursCfg(cfg, who, p), t) : off);
  const mine = who => (many && who ? { for: who } : {});
  const th = threadsJson(t);
  const ownerOf = new Map(th.threads.filter(x => x.owner).map(x => [x.to, x.owner]));
  const threadOf = new Map();
  for (const x of th.threads) for (const m of x.messages) if (m.questionId != null) threadOf.set(m.questionId, x.to);
  for (const q of questionsJson(cfg, t).questions) {
    if (q.state !== 'open' || !q.oneWay) continue;
    const who = threadOf.get(q.id) || q.agent || q.who;
    out.push({ key: `q${q.id}`, kind: q.needsYou ? 'needs' : 'question', who, text: q.text, q: String(q.id), thread: who, options: q.options || null, held: q.held,
      ...(q.prio === 'urgent' && { urgent: true }), ...mine(q.for) });
  }
  // The rest of what needs them, as the brief has it: a question an agent ended its turn on, a full
  // disk (once a day, however often it fills), dibs itself broken.
  for (const n of b.needs) {
    if (n.kind === 'ask') out.push({ key: n.id, kind: 'needs', who: n.who, text: n.all.map(x => x.text).join(' '), thread: n.who, held: offFor(ownerOf.get(n.who)), ...mine(ownerOf.get(n.who)) });
    else if (n.kind === 'disk') out.push({ key: n.id, kind: 'machine', who: n.text, text: n.detail, held: off });
    else if (n.kind === 'dibs') out.push({ key: `alert:${n.id}`, kind: 'machine', who: n.text, text: n.detail || n.text, held: off });
  }
  for (const x of th.threads) {
    if (!x.unread || inner.has(x.to)) continue;
    const unread = x.messages.filter(m => m.from === 'agent' && m.kind !== 'delivered').slice(-x.unread);
    // A poll buzzes as a note does; a note marked needs-you (dibs say --kind needs-you) as a question that needs the person.
    for (const m of unread) if (m.kind === 'note' || m.kind === 'poll') out.push({ key: m.id, kind: m.badge === 'needs-you' ? 'needs' : 'note', who: x.desk ? 'dibs' : x.to,
      text: m.kind === 'poll' ? `Poll: ${m.text}` : m.summary ?? m.text, thread: x.to, held: offFor(x.owner), ...mine(x.owner) });
  }
  for (const x of handoffsNow(t)) {
    // Work a session left unfinished (src/carry.mjs): the person hears at once when no listening
    // agent was offered it, else once that one gives it back or lets it sit. Not once it's given to someone.
    if (x.carry) {
      const c = x.carry;
      if (inner.has(c.who)) continue;
      if (x.state === 'open' && !x.to && (!c.offered || c.returned || t - c.offeredAt >= HANDOFF_WAIT))
        out.push({ key: `carry:${x.id}:${c.stoppedAt}`, kind: 'carry', who: c.who, text: `${x.title}. Pick it up?`, thread: c.who, held: off });
      continue;
    }
    // A work item (dibs work add) waits to be claimed by design; only a handoff nobody took is news.
    // Keyed by its old h id, so a handoff pushed before ids became w isn't pushed again.
    if (x.state === 'open' && !x.kind && x.from !== 'the person' && !inner.has(x.from) && t - x.at >= HANDOFF_WAIT) out.push({ key: x.id.replace(/^w/, 'h'), kind: 'handoff', who: x.from, text: x.title, held: off });
  }
  // What agents finished, and what they say they're stuck on: the person shouldn't have to look.
  for (const k of tasks(readPosts({ since: t - TASK_NEWS - 864e5 }), t)) {
    const at = k.state === 'done' ? k.doneAt : k.state === 'blocked' ? k.last : 0;
    if (!at || t - at > TASK_NEWS || k.closedBy || inner.has(k.who)) continue;
    const kind = k.state === 'done' ? 'done' : 'stuck';
    const owner = k.owner || ownerOf.get(k.who);
    out.push({ key: `${kind}:${k.who}:${k.agentId || ''}:${k.task || k.project || ''}:${at}`, kind, who: k.who, text: k.task ? `${k.task}: ${k.text}` : k.text, thread: k.who, held: offFor(owner), ...mine(owner) });
  }
  // What dibs saw an agent ship. Commits, pushes and test runs stay on the page and in the recap.
  for (const x of trailNow({ since: t - TASK_NEWS, t, events: [] })) {
    if (x.ships) out.push({ key: `trail:${x.id}`, kind: 'shipped', who: x.who, text: `${x.text}${x.repo ? ` in ${x.repo}` : ''}`, thread: x.who, auto: true, held: off });
  }
  // A standing rule an agent set answers questions in the person's place: they hear of it.
  for (const r of readRules()) if (r.byAgent) out.push({ key: `rule:${r.id}`, kind: 'rule', who: r.by, text: describeRule(r), held: off });
  // Spend nearing a cap: once at NEAR and once past it, each period.
  for (const c of capsNear(t)) {
    const over = c.used > c.limit;
    out.push({ key: `spend:${c.per}:${c.on || ''}:${c.project || ''}:${c.since}:${over ? 'over' : 'near'}`, kind: 'spend', who: c.name,
      text: `${money(c.used)} of the ${money(c.limit)} cap ${c.per === 'day' ? 'today' : 'this month'} (${Math.round(c.pct * 100)}%), spent or held.`, held: off, over });
  }
  const h = halted(peek(), t);
  // Only an agent's hold: the person knows about their own.
  if (h?.by && !h.byPerson && !h.by.startsWith('the person')) out.push({ key: `halt${h.at}`, kind: 'halt', who: h.by, text: h.reason || `No new jobs start ${haltUntil(h)}.`, held: off });
  return out;
}

// The brief, at most this often: the connector looks every second, and the brief reads transcripts.
const BRIEF_EVERY = 10e3;
let briefly = null;
function briefFor(t) {
  if (!briefly || Math.abs(t - briefly.at) >= BRIEF_EVERY) briefly = { at: t, v: briefNow({ t, done: [] }) };
  return briefly.v;
}

const TITLES = { machine: w => w, question: w => `${w} asks`, needs: w => `${w} needs you`, note: w => w, handoff: w => `Nobody took ${w}'s handoff`, carry: w => `${w} stopped mid-task`, done: w => `${w} finished`, stuck: w => `${w} is stuck`, shipped: w => `${w} shipped`, halt: w => `${w} put new jobs on hold`, rule: w => `${w} set a standing rule`,
  spend: (w, x) => (x.over ? `Spend on ${w} passed its cap` : `Spend on ${w} is near its cap`) };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// What one notification says about these things, and where tapping it goes.
export function describe(items) {
  if (items.length === 1) {
    const [x] = items;
    return { v: 1, kind: x.kind, title: cut(TITLES[x.kind](x.who, x), TITLE_MAX), body: ASKING.has(x.kind) ? askBody(x.text, BODY_MAX) : cut(x.text, BODY_MAX), ...(x.auto && { auto: true }),
      ...(x.q && { q: x.q }), ...(x.thread && { thread: x.thread }), ...(x.options && x.kind === 'question' && { options: x.options.slice(0, 4).map(o => cut(o, 40)) }) };
  }
  const count = k => items.filter(x => x.kind === k).length;
  const qs = items.filter(x => x.q).length, notes = count('note'), done = count('done'), stuck = count('stuck'), shipped = count('shipped');
  const rest = items.length - qs - notes - done - stuck - shipped;
  const title = [stuck && `${stuck} stuck`, qs && plural(qs, 'question'), notes && plural(notes, 'note'), done && `${done} finished`, shipped && `${shipped} shipped`, rest && plural(rest, 'other thing')].filter(Boolean).join(', ');
  const lines = items.slice(0, LINES).map(x => cut(`${x.who}: ${ASKING.has(x.kind) && x.text?.length > LINE_MAX ? askOf(x.text).ask : x.text}`, LINE_MAX));
  if (items.length > LINES) lines.push(`and ${items.length - LINES} more`);
  const threads = [...new Set(items.map(x => x.thread).filter(Boolean))];
  return { v: 1, kind: 'many', title, body: lines.join('\n'), n: items.length,
    ...(threads.length === 1 && items.every(x => x.thread) && { thread: threads[0] }) };
}

// What one phone hears of items: its person's (dibs people set <name> --device), and what's
// everyone's, as their notify setting allows. A phone that's nobody's hears only what's everyone's
// once two or more people are named (the owner, 2026-11-26), and everything before that.
const ASKS = new Set(['question', 'needs']);
export function forPhone(items, did, p = readPeople()) {
  const who = byDevice(p, did);
  if (!who) return several(p) ? items.filter(x => !x.for) : items;
  const notify = p[who].notify || 'all';
  if (notify === 'off') return [];
  return items.filter(x => (!x.for || x.for === who) && (notify === 'all' || ASKS.has(x.kind)));
}

// push.json: seen, and sent (when each of the last hour's notifications went, for the budget), so a
// restarted connector neither repeats itself nor starts a fresh hour.
function readPush() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { seen: Array.isArray(j.seen) ? new Set(j.seen) : null, sent: Array.isArray(j.sent) ? j.sent.filter(Number.isFinite) : [] };
  } catch { return { seen: null, sent: [] }; }
}
// The brief's own ids (src/brief.mjs), told once however often they come and go.
const RETURNS = /^(a[0-9a-f]{10}|disk-\d{4}-\d\d-\d\d)$/, RETURNS_KEPT = 100;
const readSeen = () => readPush().seen;
function writeSeen(seen, sent = readPush().sent) {
  const tmp = `${FILE}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ seen: [...seen], sent }), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

// What a change to any of the sources looks like from outside: their files' times, and the minute
// (the person's hours start on one, a handoff turns ten minutes old on one, and a merge noted on the
// trail before it ran shows in the reflog by the next).
const SOURCES = ['questions.json', 'messages.json', 'handoffs.json', 'rules.json', 'spend.json'].map(f => path.join(HOME, f)).concat(paths.state, paths.config, PROGRESS, TRAIL);
const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

// The connector's notifier. phones(): paired devices with a push registration, [{ did, rth, tok,
// key }]. send(text): to the relay, false when it isn't connected. forget(rth, tok): the relay says
// that token is dead.
export function pusher({ mid, phones, send, forget, clock = now, cfg = loadConfig }) {
  let pending = new Map(), firstAt = 0, grewAt = 0, lastSent = 0, sig = '';
  function refresh(t) {
    const all = gather(cfg(), t);
    let seen = readSeen();
    // The first look, ever: what's already there was there before notifications.
    if (!seen) { writeSeen(new Set(all.map(x => x.key))); pending = new Map(); return; }
    // Keys of things gone (read, answered, taken) are let go of; they never come back. Two do: a disk
    // that's full again the same day, and what an agent asked while something else stood in front of it.
    const keys = new Set(all.map(x => x.key));
    const back = [...seen].filter(k => !keys.has(k) && RETURNS.test(k)).slice(-RETURNS_KEPT);
    const kept = new Set([...seen].filter(k => keys.has(k) || back.includes(k)));
    if (kept.size !== seen.size) writeSeen(seen = kept);
    const next = new Map(all.filter(x => !x.held && !seen.has(x.key)).map(x => [x.key, x]));
    if ([...next.keys()].some(k => !pending.has(k))) { grewAt = t; if (!pending.size) firstAt = t; }
    pending = next;
  }
  function flush(t) {
    const sent = readPush().sent.filter(x => t - x < HOUR);
    const cap = attention(cfg());
    // Over budget: only urgent questions go now; the rest stay pending for when the hour has room.
    const items = [...pending.values()].filter(x => cap == null || sent.length < cap || x.urgent);
    if (!items.length) return false;
    const list = phones();
    // Each phone hears what's for its person, or everything when it's nobody's in particular.
    const n = list.map(p => {
      const mine = forPhone(items, p.did);
      return mine.length ? { h: p.rth, tok: p.tok, d: sealPush(Buffer.from(p.key, 'base64url'), mid, p.did, describe(mine)) } : null;
    }).filter(x => x?.d);
    if (n.length) {
      if (!send(JSON.stringify({ t: 'push', id: b64u(crypto.randomBytes(9)), n }))) return false;
      lastSent = t;
      sent.push(t);
    }
    // Sent, or nobody to send it to: either way it's been dealt with, and won't go out later.
    const seen = readSeen() || new Set();
    for (const x of items) { seen.add(x.key); pending.delete(x.key); }
    writeSeen(seen, sent);
    return true;
  }
  return {
    tick() {
      // Sessions that ended mid-task become handoffs on some process's look; the connector is one that's always up.
      sweepSoon();
      const t = clock();
      const s = SOURCES.map(mtime).join(',') + `,${Math.floor(t / 60e3)}`;
      if (s !== sig) { sig = s; refresh(t); }
      if (!pending.size) return false;
      if (t - grewAt < QUIET && t - firstAt < MAX_HOLD) return false;
      if (t - lastSent < GAP) return false;
      return flush(t);
    },
    // The relay's answer: a token Apple called dead is forgotten here too.
    answer(m) {
      const sent = new Map(phones().map(p => [p.rth, p.tok]));
      for (const r of Array.isArray(m?.r) ? m.r : []) if (r?.gone === true && sent.has(r.h)) forget(r.h, sent.get(r.h));
    },
    get pending() { return [...pending.values()]; },
  };
}
