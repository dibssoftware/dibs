// Standing rules: the person answers a kind of question once, and dibs answers it the same way
// every time after. "Always yes to TestFlight uploads", "never deploy to production after 18:00",
// "no to deleting simulators other than dibs-pool".
//
// Matching is plain and can be explained in a line: no model reads the question. A rule covers
// questions asked with its --about (a kind the asker names, like testflight or deploy), and then
// only if every --if word is in the question itself, no --unless word is anywhere in it, and the
// clock is inside its --between. Two rules that both cover a question and disagree answer neither:
// the question goes on as if there were no rules. A --needs-you question (a login, a code on the
// person's phone) never gets a rule's answer: no answer does what only the person can.
//
// Rules keep their own file and lock, as questions do. dibs question reads the file without the
// lock (writes are renames) and takes the lock only to count a rule's use.
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './config.mjs';
import { actor, logChange } from './owner.mjs';
import { underLock, commit } from './lock.mjs';
import { clock, die, dur, now, say, fakeFull } from './util.mjs';
import { bold, dim, amber, wrap } from './style.mjs';
import { readJSON } from './durable.mjs';

const FILE = path.join(HOME, 'rules.json');
const LOCK = path.join(HOME, 'rules.lock');
// Writes take milliseconds: a live holder past this is stuck on something else, and the caller hears so.
const LOCK_WAIT = 15e3;
// A kind of question: short enough to type, plain enough to match exactly.
export const ABOUT = /^[a-z0-9][a-z0-9._-]{0,39}$/;
// Enough to stop a typo'd loop from making thousands; far more than a person keeps in their head.
const MOST = 200;

function locked(fn) {
  const r = underLock(LOCK, h => {
    const s = load();
    const before = JSON.stringify(s);
    const out = fn(s);
    if (JSON.stringify(s) !== before) commit(h, FILE, JSON.stringify(s, null, 1), { fake: () => fakeFull('state') });
    return out;
  }, { wait: LOCK_WAIT, files: [FILE] });
  if (!r) die(`${LOCK} is held by a dibs that's still running, and stayed held for ${LOCK_WAIT / 1000}s. Nothing was changed: run the same command again.`, 75);
  return r.out;
}

function load() {
  let s = {};
  try { s = readJSON(FILE); } catch (e) {
    if (e.code !== 'ENOENT') say(`${FILE} was unreadable (${e.message}); no rule answers anything until it's fixed or removed.`);
  }
  s.seq ||= 0; s.rules ||= [];
  return s;
}

// Every rule, read without the lock.
export const readRules = () => load().rules;

// "18:00" -> minutes since midnight, or null.
function readTime(hhmm) {
  const m = String(hhmm).match(/^(\d{1,2}):(\d{2})$/);
  return m && Number(m[1]) <= 23 && Number(m[2]) <= 59 ? Number(m[1]) * 60 + Number(m[2]) : null;
}
// Inside start-end on the clock; an end before the start runs past midnight, as dibs hours does.
function inside(w, t) {
  const d = new Date(t), at = d.getHours() * 60 + d.getMinutes();
  const a = readTime(w.start), b = readTime(w.end);
  return a <= b ? at >= a && at < b : at >= a || at < b;
}

const lower = s => String(s ?? '').toLowerCase();
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A whole word or phrase: "upload" is in "upload build 12", not in "uploads" or "reupload".
const hasWord = (text, w) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(lower(w))}($|[^\\p{L}\\p{N}])`, 'u').test(lower(text));

// Why this rule doesn't answer this question, or null when it does. q: { about, text, purpose,
// cantUndo, needsYou, options }.
export function misses(rule, q, t = now()) {
  if (rule.about !== q.about) return `it's about ${rule.about}, the question is about ${q.about || 'nothing (no --about)'}`;
  // An agent may set a rule, but only the person's own rules answer what can't be undone.
  if (rule.byAgent && q.cantUndo != null) return `${rule.by}, an agent, set it, and an agent's rule answers only what can be undone: this is a one-way door, so it goes to the person`;
  // --if words must be in what's asked: the question and what can't be undone.
  const asked = `${q.text} ${q.cantUndo || ''}`;
  const absent = (rule.if || []).filter(w => !hasWord(asked, w));
  if (absent.length) return `the question doesn't say ${absent.map(w => `"${w}"`).join(' or ')}`;
  // --unless words count anywhere, the asker's reasons too: when in doubt, the rule steps aside.
  const all = lower([q.text, q.purpose, q.cantUndo, q.needsYou, ...(q.options || [])].filter(Boolean).join(' '));
  const present = (rule.unless || []).filter(w => all.includes(lower(w)));
  if (present.length) return `the question mentions ${present.map(w => `"${w}"`).join(' and ')}`;
  if (rule.between && !inside(rule.between, t)) return `it's ${clock(t)}, outside ${rule.between.start}-${rule.between.end}`;
  if (q.options && !q.options.some(o => lower(o) === lower(rule.answer))) return `its answer, ${rule.answer}, isn't one of the options (${q.options.join(', ')})`;
  return null;
}

// What the rules say about a question: { rule, answer } when exactly one answer comes from them,
// { clash: [rules] } when rules that cover it disagree, else { none, near } with the rules about
// the same kind and why each stepped aside.
export function ruleFor(q, list = readRules(), t = now()) {
  if (!q.about) return { none: 'it has no --about, so no rule covers it', near: [] };
  const same = list.filter(r => r.about === q.about);
  const hits = same.filter(r => !misses(r, q, t));
  const near = same.filter(r => misses(r, q, t)).map(r => ({ rule: r, why: misses(r, q, t) }));
  if (q.needsYou != null) return { none: 'it needs the person to do something, and no rule can', near };
  if (!hits.length) return { none: same.length ? `no rule about ${q.about} covers it` : `there are no rules about ${q.about}`, near };
  const answers = new Set(hits.map(r => lower(r.answer)));
  if (answers.size > 1) return { clash: hits, near };
  // The most particular rule explains it best: the one with the most conditions.
  const conds = r => (r.if || []).length + (r.unless || []).length + (r.between ? 1 : 0);
  const rule = [...hits].sort((a, b) => conds(b) - conds(a))[0];
  return { rule, answer: q.options?.find(o => lower(o) === lower(rule.answer)) ?? rule.answer, near };
}

// What a rule says, in a line: "about testflight, if it says upload: yes".
export function describeRule(r) {
  const when = [
    r.if?.length && `if it says ${r.if.map(w => `"${w}"`).join(' and ')}`,
    r.unless?.length && `unless it mentions ${r.unless.map(w => `"${w}"`).join(' or ')}`,
    r.between && (r.between.end === '00:00' ? `after ${r.between.start}` : r.between.start === '00:00' ? `before ${r.between.end}` : `between ${r.between.start} and ${r.between.end}`),
  ].filter(Boolean).join(', ');
  return `about ${r.about}${when ? `, ${when}` : ''}: ${r.answer}`;
}

// A rule answered question qid: counted on the rule, for the list. Best effort: the answer
// already stands, and a lost count is no reason to fail the asker.
export function noteHit(id, qid, t = now()) {
  try { locked(s => { const r = s.rules.find(x => x.id === id); if (r) Object.assign(r, { hits: (r.hits || 0) + 1, lastAt: t, lastQuestion: qid }); }); } catch {}
}

const shown = r => ({ id: r.id, about: r.about, answer: r.answer, if: r.if || [], unless: r.unless || [], between: r.between || null, why: r.why || null,
  by: r.by, byAgent: !!r.byAgent, at: r.at, hits: r.hits || 0, lastAt: r.lastAt || null, lastQuestion: r.lastQuestion ?? null, says: describeRule(r) });
export const rulesJson = () => ({ rules: readRules().map(shown) });

// Which questions a rule covers, whatever it answers: two rules with the same conditions only ever clash.
const conditions = r => JSON.stringify([r.about, (r.if || []).map(lower).sort(), (r.unless || []).map(lower).sort(), r.between || null]);
const words = v => v.split(',').map(x => x.trim()).filter(Boolean);
const USE = 'dibs rules add --about testflight --answer yes [--if upload] [--unless production] [--between 18:00-08:00] -m "why"';

function parseAdd(args) {
  const o = { if: [], unless: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], next = () => args[++i] ?? die(`${a} needs a value. ${USE}`);
    if (a === '--about') o.about = lower(next().trim());
    else if (a === '--answer') o.answer = next().trim();
    else if (a === '--if') o.if.push(...words(next()));
    else if (a === '--unless') o.unless.push(...words(next()));
    else if (a === '--between') o.between = next();
    else if (a === '--after') o.between = `${next()}-00:00`;
    else if (a === '--before') o.between = `00:00-${next()}`;
    else if (a === '-m' || a === '--msg') o.why = next().trim();
    else die(`unknown ${a.startsWith('-') ? 'flag' : 'word'} ${a}. ${USE}`);
  }
  if (!o.about || !ABOUT.test(o.about)) die(`a rule needs --about: the kind of question it answers, in lowercase letters, digits and dashes (testflight, deploy, simulators). Nothing was added. ${USE}`);
  if (!o.answer) die(`a rule needs --answer: what it says every time (yes, no, or an option). Nothing was added. ${USE}`);
  if (o.between != null) {
    const [start, end, extra] = String(o.between).split('-');
    if (extra != null || readTime(start) == null || readTime(end) == null || readTime(start) === readTime(end))
      die(`can't read --between ${o.between}. Use 18:00-08:00 (an end before the start runs past midnight), --after 18:00 or --before 09:00. Nothing was added.`);
    o.between = { start: start.padStart(5, '0'), end: end.padStart(5, '0') };
  }
  return o;
}

// dibs rules [--json] | add ... | test "question" --about x [...] | remove <id>
export async function rulesCmd(args) {
  const [verb, ...rest] = args;
  if (verb === 'add') return add(rest);
  if (verb === 'remove' || verb === 'rm') return remove(rest);
  if (verb === 'test') return (await import('./questions.mjs')).testRule(rest);
  if (verb && verb !== '--json') die(`dibs rules takes add, test, remove or --json, not ${verb}. ${USE}`);
  if (rest.length) die(`unknown ${rest[0]}. Try: dibs rules [--json]`);
  if (verb === '--json') return console.log(JSON.stringify(rulesJson(), null, 1));
  const list = readRules(), t = now();
  if (!list.length) return console.log(`No standing rules: every question goes the usual way. Add one: ${USE}`);
  const out = [bold(`${list.length} standing rule${list.length > 1 ? 's' : ''}. A question asked with the same --about gets its answer at once.`)];
  for (const r of list) {
    out.push('', `  ${r.id}  ${describeRule(r)}`);
    if (r.why) out.push(dim(wrap(`      ${r.why}`, '      ')));
    const used = r.hits ? `answered ${r.hits} question${r.hits > 1 ? 's' : ''}, last #${r.lastQuestion} ${dur(t - r.lastAt)} ago` : 'not used yet';
    out.push(dim(`      set by ${r.by} ${dur(t - r.at)} ago; ${used}`));
    if (r.byAgent) out.push(amber('      set by an agent, not the person'));
  }
  out.push('', `Remove one: dibs rules remove ${list[0].id}    Try one: dibs rules test "Upload build 12 to TestFlight?" --about ${list[0].about}`);
  console.log(out.join('\n'));
}

function add(args) {
  const o = parseAdd(args);
  const who = actor();
  const r = locked(s => {
    if (s.rules.length >= MOST) return { full: true };
    const same = s.rules.find(x => conditions(x) === conditions(o));
    if (same && lower(same.answer) === lower(o.answer)) return { rule: { ...same }, again: true };
    const rule = { id: `r${++s.seq}`, about: o.about, answer: o.answer, ...(o.if.length && { if: o.if }), ...(o.unless.length && { unless: o.unless }),
      ...(o.between && { between: o.between }), ...(o.why && { why: o.why }), by: who.name, ...(who.agent && { byAgent: true }), ...(who.via && { via: who.via }), at: now(), hits: 0 };
    s.rules.push(rule);
    // The same conditions with another answer: the new one replaces it.
    const replaced = same ? s.rules.splice(s.rules.indexOf(same), 1)[0] : null;
    return { rule: { ...rule }, replaced };
  });
  if (r.full) die(`there are already ${MOST} rules. Remove some first: dibs rules`, 1);
  if (r.again) return console.log(`${r.rule.id} already says that: ${describeRule(r.rule)}. Nothing changed.`);
  logChange('rule', { rule: r.rule.id, says: describeRule(r.rule), ...(r.replaced && { replaced: r.replaced.id }) });
  console.log(`${r.rule.id}: ${describeRule(r.rule)}.${r.replaced ? ` It replaces ${r.replaced.id}, which answered ${r.replaced.answer} to the same questions.` : ''}`);
  // An agent's rule answers two-way doors only (src/questions.mjs ruleFor): a one-way door of its kind still goes to the person.
  say(`questions asked with --about ${r.rule.about} that it covers get ${r.rule.answer} at once, ${r.rule.byAgent ? "two-way doors only: one-way doors still go to the person, since an agent set it" : 'one-way doors too'}, and the person sees which rule answered.`
    + ` Check one: dibs rules test "..." --about ${r.rule.about}. Remove it: dibs rules remove ${r.rule.id}`);
}

function remove(args) {
  const id = args[0];
  if (!id || args.length > 1) die('which rule? dibs rules remove <id> (the ids: dibs rules)');
  const r = locked(s => {
    const i = s.rules.findIndex(x => x.id === id);
    return i < 0 ? null : s.rules.splice(i, 1)[0];
  });
  if (!r) die(`no rule ${id}. See them: dibs rules`, 1);
  logChange('rule removed', { rule: r.id, says: describeRule(r) });
  console.log(`removed ${r.id} (${describeRule(r)}). Questions about ${r.about} go the usual way again.`);
}
