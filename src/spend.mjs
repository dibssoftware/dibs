// Money as a shared resource. Agents spend real money (ad budgets, cloud bills, paid APIs,
// on-demand VMs, domains), and like the simulator it exists once: two agents each keeping under
// "the $210 ads budget" spend $420. dibs keeps one ledger of what agents say they spent or are
// about to spend, caps on it per day or month (overall, per category, per project) set by the
// person or an agent on the record, and a check before spending that brings the person a one-way
// door when a cap would be passed.
//
//   dibs spend 3.00 --on apple-ads -m "keyword bids"       spent (the project is the repo's, or --project)
//   dibs spend hold 210 --on apple-ads -m "monthly budget"  about to commit it: counts against caps until
//                                                           closed; payments --against it draw it down
//   dibs spend check 50 --on apple-ads -m "why"            exit 0 within every cap; over one, the person
//                                                           decides (exit OVER when they say no)
//   dibs spend cap 210 --on apple-ads --per month           a cap (off to lift it)
//
// The ledger is only what agents and dibs record: dibs reads no bills and calls no billing API.
// Amounts are whole cents. Its own file and lock, as questions keep theirs: nothing here decides
// who runs next, and the page and the phone's notifier read it without the lock.
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './config.mjs';
import { identity } from './proc.mjs';
import { actor, logChange } from './owner.mjs';
import { event } from './events.mjs';
import { projectKey } from './files.mjs';
import { underLock, commit } from './lock.mjs';
import { clock, die, now, say, fakeFull } from './util.mjs';
import { bold, dim, amber, red } from './style.mjs';
import { readJSON } from './durable.mjs';

const FILE = path.join(HOME, 'spend.json');
const LOCK = path.join(HOME, 'spend.lock');
// Writes take milliseconds: a live holder past this is stuck on something else, and the caller hears so.
const LOCK_WAIT = 15e3;
// Entries are kept this long: a cap needs only this month, but the person asks what ads cost in March.
const KEEP = 400 * 864e5;
// A cap this full is the person's business before it's passed: the phone hears (src/push.mjs),
// and the page, the recap and dibs spend flag it.
export const NEAR = 0.8;
// The person said no (or anything but yes) to spending past a cap. Its own code, so an agent
// never reads it as "nothing matched" (1) or as a wait that gave up (75).
export const OVER = 78;
// The newest entries dibs spend and the page list.
const RECENT = 12;
const PERS = { day: 'today', month: 'this month' };
const USE = 'dibs spend 3.00 --on apple-ads -m "keyword bids"';

function locked(fn) {
  const r = underLock(LOCK, h => {
    const s = load();
    const before = JSON.stringify(s);
    const t = now();
    s.entries = s.entries.filter(e => t - e.at < KEEP);
    const out = fn(s);
    if (JSON.stringify(s) !== before) commit(h, FILE, JSON.stringify(s, null, 1), { fake: () => fakeFull('state') });
    return out;
  }, { wait: LOCK_WAIT, files: [FILE] });
  if (!r) die(`${LOCK} is held by a dibs that's still running, and stayed held for ${LOCK_WAIT / 1000}s. Nothing was recorded: run the same command again.`, 75);
  return r.out;
}

// Writes are renames, so reading without the lock always sees a whole file.
function load() {
  let s = {};
  try { s = readJSON(FILE); } catch (e) {
    if (e.code !== 'ENOENT') say(`${FILE} was unreadable (${e.message}); reading it as an empty ledger.`);
  }
  s.seq ||= 0; s.entries ||= []; s.caps ||= [];
  return s;
}

// "3", "3.5", "$1,200.00" -> cents, or null.
export function cents(x) {
  const m = String(x ?? '').replace(/,/g, '').trim().match(/^\$?(\d{1,9})(?:\.(\d{1,2}))?$/);
  return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : null;
}
export const money = c => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Where this period began, in local time: caps reset at midnight and on the 1st.
export function periodStart(per, t = now()) {
  const d = new Date(t);
  return per === 'day' ? new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() : new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}

const applies = (c, on, project) => (!c.on || c.on === on) && (!c.project || c.project === project);
export const capName = c => (c.on && c.project ? `${c.on} for ${c.project}` : c.on || (c.project ? `everything for ${c.project}` : 'all spend'));
const sameCap = (a, b) => a.per === b.per && (a.on || null) === (b.on || null) && (a.project || null) === (b.project || null);

// What an entry counts against caps now: a payment its amount; an open hold what's left of it
// after the payments made against it (those count themselves).
function counted(s, e, t) {
  if (!e.hold) return e.amount;
  if (e.closed || (e.until && t >= e.until)) return 0;
  const drawn = s.entries.filter(x => x.against === e.id).reduce((k, x) => k + x.amount, 0);
  return Math.max(0, e.amount - drawn);
}

// A cap as everyone sees it: spent and held in its period so far.
function capView(s, c, t) {
  const from = periodStart(c.per, t);
  const used = s.entries.filter(e => e.at >= from && e.at <= t && applies(c, e.on, e.project)).reduce((k, e) => k + counted(s, e, t), 0);
  return { on: c.on || null, project: c.project || null, per: c.per, limit: c.limit, by: c.by, at: c.at, name: capName(c), since: from, used, pct: c.limit ? used / c.limit : 1 };
}

// Payments since a time, by project, agent and category; and what open holds still count.
function totals(s, since, t) {
  const paid = s.entries.filter(e => !e.hold && e.at >= since && e.at <= t);
  const by = key => {
    const m = new Map();
    for (const e of paid) m.set(e[key] || null, (m.get(e[key] || null) || 0) + e.amount);
    return [...m].sort((a, b) => b[1] - a[1]).map(([name, amount]) => ({ name, amount }));
  };
  const held = s.entries.filter(e => e.hold && e.at >= since && e.at <= t).reduce((k, e) => k + counted(s, e, t), 0);
  return { since, total: paid.reduce((k, e) => k + e.amount, 0), held, byProject: by('project'), byAgent: by('who'), byOn: by('on') };
}

const shownEntry = (s, e, t) => ({ id: e.id, at: e.at, amount: e.amount, on: e.on, project: e.project, who: e.who, note: e.note,
  ...(e.hold && { hold: true, left: counted(s, e, t), until: e.until || null, closed: e.closed || null }), ...(e.against && { against: e.against }) });

// What the page, the phone and dibs spend --json read. Without the lock.
export function spendJson(t = now(), s = load()) {
  return {
    // Amounts are whole cents.
    now: t, unit: 'cents', today: totals(s, periodStart('day', t), t), month: totals(s, periodStart('month', t), t),
    caps: s.caps.map(c => capView(s, c, t)),
    holds: s.entries.filter(e => e.hold && counted(s, e, t) > 0).map(e => shownEntry(s, e, t)),
    recent: s.entries.slice(-RECENT).reverse().map(e => shownEntry(s, e, t)),
  };
}

// Caps at NEAR or past, for the notifier and the recap.
export function capsNear(t = now()) {
  return spendJson(t).caps.filter(c => c.pct >= NEAR);
}

// Payments between two times, for the recap: the total, by project and by agent.
export function spentBetween(since, t = now()) {
  const s = load();
  const r = totals(s, since, t);
  return { total: r.total, byProject: r.byProject, byAgent: r.byAgent, near: s.caps.map(c => capView(s, c, t)).filter(c => c.pct >= NEAR) };
}

// The project a spend is for when --project doesn't say: the repo it's made from (the sender's,
// for a job from another machine), or none outside a repo.
function projectHere() {
  const base = k => k.replace(/\/+$/, '').split(/[/:]/).pop().replace(/\.git$/, '').toLowerCase() || null;
  if (process.env.DIBS_REPO) return base(process.env.DIBS_REPO);
  try {
    const k = projectKey(process.cwd());
    if (/^[\w+.-]+:\/\/|@/.test(k) || fs.existsSync(path.join(k, '.git'))) return base(k);
  } catch {}
  return null;
}

const NAME = /^[a-z0-9][\w.:-]{0,39}$/;
const nameOf = (v, flag) => {
  const x = String(v).trim().toLowerCase();
  return NAME.test(x) ? x : die(`${flag} takes a short name (letters, digits, - _ . :), like ${flag === '--on' ? 'apple-ads' : 'poker'}; not "${v}"`);
};
const idOf = v => {
  const m = String(v ?? '').match(/^s?(\d+)$/);
  return m ? Number(m[1]) : die(`an entry is its id from dibs spend, like s4; not "${v}"`);
};
// 30d, 12h, 90m.
const span = (v, flag) => {
  const m = String(v).match(/^(\d+(?:\.\d+)?)([mhd])$/);
  return m ? parseFloat(m[1]) * { m: 6e4, h: 36e5, d: 864e5 }[m[2]] : die(`${flag} takes how long, like 30d, 12h or 90m; not "${v}"`);
};

function parse(args) {
  const o = { words: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], next = () => args[++i] ?? die(`${a} needs a value`);
    if (a === '--on') o.on = nameOf(next(), '--on');
    else if (a === '--project') o.project = nameOf(next(), '--project');
    else if (a === '-m' || a === '--msg') o.note = next().trim();
    else if (a === '--per') { o.per = next(); if (!PERS[o.per]) die('--per is day or month'); }
    else if (a === '--for') o.for = span(next(), '--for');
    else if (a === '--since') o.since = span(next(), '--since');
    else if (a === '--against') o.against = idOf(next());
    else if (a === '--recommend') o.recommend = next().trim();
    else if (a === '-p' || a === '--priority') o.prio = next();
    else if (a === '--timeout') o.timeout = next();
    else if (a === '--no-wait') o.noWait = true;
    else if (a === '--as') o.as = next();
    else if (a === '--json') o.json = true;
    else if (a.startsWith('-') && a.length > 1 && cents(a) == null) die(`unknown flag ${a}. Every flag: dibs help all`);
    else o.words.push(a);
  }
  return o;
}

function amountOf(o, what) {
  if (o.words.length !== 1) die(`${what}: one amount, then flags. ${USE}`);
  const c = cents(o.words[0]);
  if (!c) die(`"${o.words[0]}" isn't an amount above 0. Amounts look like 3, 3.50 or 1,200.00. ${USE}`);
  return c;
}

// dibs spend <amount> | hold <amount> | check <amount> | cap <limit|off> | close <id> | [list] [--json]
export async function spend(args) {
  const [verb, ...rest] = args;
  if (verb === 'check') return check(rest);
  if (verb === 'cap') return capCmd(rest);
  if (verb === 'hold') return add(rest, true);
  if (verb === 'close') return closeHold(rest);
  if (verb === 'list') return list(rest);
  if (verb == null || (verb.startsWith('-') && cents(verb) == null)) return list(args);
  return add(args, false);
}

const where = e => `${e.on}${e.project ? ` for ${e.project}` : ''}`;
const capLine = c => `${c.name} ${PERS[c.per]}: ${money(c.used)} of ${money(c.limit)} (${Math.round(c.pct * 100)}%)`;

function add(args, hold) {
  const o = parse(args);
  const amount = amountOf(o, hold ? 'dibs spend hold' : 'dibs spend');
  if (!hold && o.for != null) die('--for is how long a hold lasts: dibs spend hold 210 --on apple-ads --for 30d');
  if (hold && o.against != null) die('--against draws a payment from a hold: dibs spend 42 --against s3');
  const id = identity(o);
  const here = o.project || projectHere();
  const t = now();
  const r = locked(s => {
    let from = null;
    if (o.against != null) {
      from = s.entries.find(e => e.id === o.against && e.hold);
      if (!from) return { no: `no hold s${o.against}. The holds: dibs spend` };
    }
    const on = o.on || from?.on;
    if (!on) return { no: `spent on what? --on <category>, like --on apple-ads. Nothing was recorded. ${USE}`, code: 2 };
    const e = { id: ++s.seq, at: t, amount, on, project: from && !o.project ? from.project : here, who: id.who, ...(id.label && { label: id.label }),
      note: o.note || '', ...(hold && { hold: true, ...(o.for != null && { until: t + o.for }) }), ...(from && { against: from.id }) };
    s.entries.push(e);
    return { e, caps: s.caps.filter(c => applies(c, e.on, e.project)).map(c => capView(s, c, t)) };
  });
  if (r.no) die(r.no, r.code || 1);
  const { e, caps } = r;
  event({ kind: 'spend', act: hold ? 'hold' : 'spent', entry: e.id, amount: e.amount, on: e.on, project: e.project, who: e.who, ...(e.against && { against: e.against }) });
  console.log(`s${e.id}`);
  say(`${hold ? 'holding' : 'recorded'} ${money(e.amount)} on ${where(e)}${hold ? `: it counts against caps until you close it (dibs spend close s${e.id})${e.until ? ` or ${clock(e.until)} on ${new Date(e.until).toLocaleDateString('en-CA')}` : ''}; record payments against it with --against s${e.id}` : ''}.`);
  for (const c of caps) {
    if (c.used > c.limit) say(red(`over the cap: ${capLine(c)}. Recorded anyway; before the next spend, dibs spend check <amount> --on ${e.on} asks the person.`));
    else if (c.pct >= NEAR) say(amber(`near the cap: ${capLine(c)}.`));
  }
}

function closeHold(args) {
  const o = parse(args);
  if (o.words.length !== 1) die('close which hold? dibs spend close s3 (the ids: dibs spend)');
  const n = idOf(o.words[0]);
  const by = actor().name;
  const r = locked(s => {
    const e = s.entries.find(x => x.id === n);
    if (!e?.hold) return { no: `no hold s${n}. The holds: dibs spend` };
    if (e.closed) return { no: `hold s${n} is already closed` };
    const left = counted(s, e, now());
    Object.assign(e, { closed: now(), closedBy: by });
    return { e: { ...e }, left };
  });
  if (r.no) die(r.no, 1);
  event({ kind: 'spend', act: 'close', entry: n, by });
  console.log(`closed hold s${n} (${money(r.e.amount)} on ${where(r.e)}): the ${money(r.left)} left of it stops counting against caps.`);
}

// dibs spend cap <limit|off> --per day|month [--on <category>] [--project <name>]
function capCmd(args) {
  const o = parse(args);
  if (!o.words.length) return list(args);
  if (o.words.length !== 1) die('dibs spend cap 210 --on apple-ads --per month (or off in place of the amount)');
  if (!o.per) die('a cap is per day or per month: --per day, --per month');
  const off = o.words[0] === 'off';
  const limit = off ? null : cents(o.words[0]);
  if (!off && !limit) die(`"${o.words[0]}" isn't an amount above 0. dibs spend cap 210 --on apple-ads --per month, or off`);
  const want = { on: o.on || null, project: o.project || null, per: o.per };
  const who = actor();
  const r = locked(s => {
    const old = s.caps.find(c => sameCap(c, want));
    if (off && !old) return { no: `there's no ${o.per === 'day' ? 'daily' : 'monthly'} cap on ${capName(want)}. The caps: dibs spend` };
    s.caps = s.caps.filter(c => !sameCap(c, want));
    if (!off) s.caps.push({ ...want, limit, by: who.name, at: now() });
    return { old: old ? old.limit : null, view: off ? null : capView(s, s.caps.at(-1), now()) };
  });
  if (r.no) die(r.no, 1);
  logChange('spend cap', { cap: want, limit, from: r.old });
  if (off) return console.log(`lifted the ${o.per === 'day' ? 'daily' : 'monthly'} cap on ${capName(want)} (it was ${money(r.old)}).`);
  console.log(`cap set: ${capLine(r.view)}. Past it, dibs spend check asks the person; past ${Math.round(NEAR * 100)}%, their phone hears.`);
}

// dibs spend check <amount> --on <category> -m "why": exit 0 within every cap that covers it.
// Over one, a one-way door only the person may answer (an agent's dibs answer is turned away),
// waited for like dibs question --wait: yes is exit 0,
// anything else is printed and exits OVER; no answer in time is 75, as for any question.
async function check(args) {
  const o = parse(args);
  const amount = amountOf(o, 'dibs spend check');
  const t = now();
  const s = load();
  // A payment out of a hold adds only what the hold doesn't already cover.
  const from = o.against != null ? s.entries.find(e => e.id === o.against && e.hold) : null;
  if (o.against != null && !from) die(`no hold s${o.against}. The holds: dibs spend`, 1);
  o.on ||= from?.on;
  if (!o.on) die(`spending on what? --on <category>, like --on apple-ads: dibs spend check ${o.words[0]} --on apple-ads -m "why"`);
  const project = o.project || from?.project || projectHere();
  const extra = from ? Math.max(0, amount - counted(s, from, t)) : amount;
  const caps = s.caps.filter(c => applies(c, o.on, project)).map(c => capView(s, c, t));
  const over = caps.filter(c => c.used + extra > c.limit);
  const record = `dibs spend ${(amount / 100).toFixed(2)} --on ${o.on}${o.project ? ` --project ${o.project}` : ''}${from ? ` --against s${from.id}` : ''} -m "what"`;
  if (!over.length) {
    console.log('ok');
    say(caps.length ? `within ${caps.length === 1 ? 'the cap' : `all ${caps.length} caps`}: ${caps.map(c => capLine({ ...c, used: c.used + extra, pct: (c.used + extra) / c.limit })).join('; ')}, with this. Go ahead, and record it as you commit it: ${record}`
      : `no cap covers ${where({ on: o.on, project })}. Go ahead, and record it as you commit it: ${record}`);
    return;
  }
  if (!o.note) die(`${money(amount)} on ${where({ on: o.on, project })} goes over ${over.map(capLine).join('; ')}, so the person decides. Say what it's for: -m "why". Nothing was asked.`);
  const detail = over.map(c => `${c.name} ${PERS[c.per]} would be ${money(c.used + extra)}, cap ${money(c.limit)} (${money(c.used)} spent or held)`).join('; ');
  const text = `Spend ${money(amount)} on ${where({ on: o.on, project })}? It goes over a spend cap.`;
  const q = [text, '--options', 'yes,no', '--recommend', o.recommend || 'yes', '-m', `${o.note} (over: ${detail})`,
    '--one-way', `money spent on ${o.on} can't be taken back`, ...(o.prio ? ['-p', o.prio] : []), ...(o.timeout ? ['--timeout', o.timeout] : []), ...(o.noWait ? [] : ['--wait'])];
  const { question } = await import('./questions.mjs');
  const { loadConfig } = await import('./config.mjs');
  const answer = await question(q, loadConfig(), { print: false, personOnly: true });
  if (o.noWait) die(`over the cap, so the person decides: asked them (dibs questions). Nothing is approved yet: run the same check again to wait for their answer.`, 75);
  const yes = String(answer).trim().toLowerCase() === 'yes';
  event({ kind: 'spend', act: yes ? 'approved' : 'refused', amount, on: o.on, project, who: identity(o).who, answer: String(answer).slice(0, 200) });
  console.log(answer);
  if (!yes) die(`not approved: don't spend it (exit ${OVER}). The answer is above; reply in your thread if it asks something.`, OVER);
  say(`approved. Go ahead, and record it as you commit it: ${record}`);
}

// dibs spend [list] [--since 30d] [--json]
function list(args) {
  const o = parse(args);
  if (o.words.length) die(`dibs spend takes an amount first (${USE}), or check, hold, close, cap or list`);
  const t = now();
  const s = load();
  const j = spendJson(t, s);
  if (o.json) return console.log(JSON.stringify(o.since ? { ...j, since: totals(s, t - o.since, t) } : j, null, 1));
  const sum = o.since ? totals(s, t - o.since, t) : j.month;
  const out = [bold(`Spent ${o.since ? `since ${new Date(t - o.since).toLocaleDateString('en-CA')}` : 'this month'}: ${money(sum.total)}${o.since ? '' : `, ${money(j.today.total)} of it today`}${sum.held ? `; ${money(sum.held)} more held` : ''}.`)];
  if (j.caps.length) {
    out.push('', '  Caps');
    for (const c of j.caps) out.push(`    ${(c.pct >= 1 ? red : c.pct >= NEAR ? amber : x => x)(capLine(c))}${dim(`  set by ${c.by}`)}`);
  } else out.push('', dim('  No caps. Set one: dibs spend cap 210 --on apple-ads --per month'));
  const row = (title, xs, none) => { if (xs.length) out.push('', `  ${title}`, ...xs.map(x => `    ${x.name ?? none}  ${money(x.amount)}`)); };
  row('By project', sum.byProject, '(no project)');
  row('By agent', sum.byAgent, '?');
  row('By category', sum.byOn, '?');
  if (j.holds.length) {
    out.push('', '  Open holds');
    for (const e of j.holds) out.push(`    s${e.id}  ${e.who}: ${money(e.left)} left of ${money(e.amount)} on ${where(e)}${e.note ? `, ${e.note}` : ''}`);
  }
  if (j.recent.length) {
    out.push('', '  Latest');
    for (const e of j.recent) out.push(dim(`    s${e.id}  ${new Date(e.at).toLocaleDateString('en-CA')} ${clock(e.at)}  ${e.who}  ${e.hold ? 'held ' : ''}${money(e.amount)} on ${where(e)}${e.note ? `: ${e.note}` : ''}`));
  }
  out.push('', `Record: ${USE}    Before spending: dibs spend check 50 --on apple-ads -m "why"`);
  console.log(out.join('\n'));
}

// Spend dibs itself knows of, with no agent to record it: an on-demand VM's time (src/ondemand.mjs).
// Never throws or exits: a ledger that can't be written mustn't stop a VM from stopping.
export function recordFor(by, { amount, on, project = null, note = '' }) {
  try {
    const t = now();
    const r = underLock(LOCK, h => {
      const s = load();
      const e = { id: ++s.seq, at: t, amount, on, project, who: by, note };
      s.entries = s.entries.filter(x => t - x.at < KEEP).concat(e);
      commit(h, FILE, JSON.stringify(s, null, 1), { fake: () => fakeFull('state') });
      return e;
    }, { wait: LOCK_WAIT, files: [FILE] });
    if (!r) throw new Error(`${LOCK} stayed held for ${LOCK_WAIT / 1000}s`);
    event({ kind: 'spend', act: 'spent', entry: r.out.id, amount, on, project, who: by });
    return r.out;
  } catch (err) { say(`couldn't record ${money(amount)} on ${on} in the spend ledger: ${err.message}`); return null; }
}
