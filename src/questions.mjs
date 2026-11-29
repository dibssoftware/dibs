// Questions for the person who runs the agents. Their attention is the
// scarcest thing on the machine, so agents queue for it like any resource:
// `dibs question` records one, the person answers when they get to it, and an
// agent that can't go on without the answer waits for it with --wait.
//
// Only one-way doors reach the person. Every question carries the asker's
// recommendation and why (--recommend, -m). Without --one-way "what can't be
// undone", it's a two-way door: dibs answers at once with the recommendation,
// logs the decision, and shows it to the person as done, to overrule with a
// message if they like. The person's standing rule: walk through two-way
// doors, bring them only what can't be undone. And --needs-you "what only the
// person can do" (a login, a captcha, a code on their phone) reaches them too: no
// agent can walk through that door, whether or not it can be undone.
//
// A question asked with --about <kind> may be answered by one of the person's standing rules
// (src/rules.mjs) instead: at once, door or not, and on the record as that rule's answer.
//
// Questions keep their own file and lock, not state.json's: the Mac app polls
// them often, and they never decide who runs next, so there's no reason to
// queue behind every waiter's lock.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, paths, loadConfig } from './config.mjs';
import { identity, isMine, makeAlive, pstart, tag } from './proc.mjs';
import { actor, logChange } from './owner.mjs';
import { readPeople, several, find, ownerOf, hoursCfg } from './people.mjs';
import { KEEP_PLACE } from './state.mjs';
import { PRIORITY_SHIFT, PRIORITIES, priority } from './schedule.mjs';
import { defaultMaxWait } from './acquire.mjs';
import { event } from './events.mjs';
import { takeAgent, talkKey } from './files.mjs';
import { messageAsker } from './talk.mjs';
import { precedent, rememberQuestion, projectHere, cite, verdict, same as sameWords, place } from './decisions.mjs';
import { checkProof } from './signed.mjs';
import { ruleFor, noteHit, describeRule, ABOUT } from './rules.mjs';
import { doorOf, yesFromAnswer, KINDS } from './doors.mjs';
import { underLock, commit } from './lock.mjs';
import { clock, die, dur, ms, now, say, sleep, fakeFull, SCHEMA } from './util.mjs';
import { bold, dim, amber, wrap } from './style.mjs';
import { readJSON } from './durable.mjs';

// Exit code for an answer turned away because only a person's word counts (as dibs secret's refusals).
const REFUSED = 78;

const FILE = path.join(HOME, 'questions.json');
const LOCK = path.join(HOME, 'questions.lock');
// Writes take milliseconds: a live holder past this is stuck on something else, and the caller hears so.
const LOCK_WAIT = 15e3;
// A waiting asker looks for its answer this often. A person reads the answer
// back slower than this, and each look is one small file read.
const POLL = 1000;
// Answered, dismissed and expired questions stay this long for the app's
// list, up to KEEP_DONE of them.
const DONE_FOR = 7 * 24 * 36e5;
const KEEP_DONE = 200;
// The plain list shows this many of the most recent closed questions.
const RECENT = 5;

const OPEN = 'open';
const DECIDED = 'decided';

function locked(fn) {
  const r = underLock(LOCK, h => {
    const s = load();
    const before = JSON.stringify(s);
    reap(s);
    const out = fn(s);
    if (JSON.stringify(s) !== before) commit(h, FILE, JSON.stringify(s, null, 1), { fake: () => fakeFull('state') });
    return out;
  }, { wait: LOCK_WAIT, files: [FILE] });
  if (!r) die(`${LOCK} is held by a dibs that's still running, and stayed held for ${LOCK_WAIT / 1000}s. Nothing was changed: run the same command again.`, 75);
  return r.out;
}

// Writes are renames, so reading without the lock always sees a whole file.
function load() {
  let s = {};
  try { s = readJSON(FILE); } catch (e) {
    if (e.code !== 'ENOENT') say(`${FILE} was unreadable (${e.message}); starting with no questions.`);
  }
  s.seq ||= 0; s.questions ||= [];
  return s;
}

// Close questions nobody is left to read the answer of. One asked with --wait
// belongs to its waiting process, and expires when that dies. A wait that gave
// up at its limit keeps the question open KEEP_PLACE for the same command to
// pick back up, as a waiter's place in line does. One asked without --wait
// belongs to the agent session that asked, and lasts until --timeout if it says.
// Agents that asked the same thing since (askers) keep it open while any of them is still there.
function reap(s, t = now()) {
  const open = s.questions.filter(q => q.state === OPEN);
  const alive = makeAlive(open.flatMap(q => [q.pid, q.spid, ...(q.askers || []).flatMap(a => [a.pid, a.spid])]).filter(Boolean));
  for (const q of open) {
    if (q.pid && !alive(q.pid, q.pstart)) q.pid = null;
    if (q.askers) {
      for (const a of q.askers) if (a.pid && !alive(a.pid, a.pstart)) a.pid = null;
      q.askers = q.askers.filter(a => a.pid || (a.keepUntil && t < a.keepUntil) || (a.spid ? alive(a.spid, a.sstart) : !a.waits));
      if (!q.askers.length) delete q.askers;
    }
    const gone = q.waits ? !q.pid && !(q.keepUntil && t < q.keepUntil)
      : (q.spid && !alive(q.spid, q.sstart)) || (!q.pid && q.due && t >= q.due);
    if (gone && !q.askers) Object.assign(q, { state: 'expired', answeredAt: t });
  }
  const done = s.questions.filter(q => q.state !== OPEN && t - (q.answeredAt || q.asked) < DONE_FOR).slice(-KEEP_DONE);
  s.questions = s.questions.filter(q => q.state === OPEN || done.includes(q));
}

// "09:00" -> minutes since midnight, or null.
function readTime(hhmm) {
  const m = String(hhmm).match(/^(\d{1,2}):(\d{2})$/);
  return m && Number(m[1]) <= 23 && Number(m[2]) <= 59 ? Number(m[1]) * 60 + Number(m[2]) : null;
}
function minutes(hhmm) {
  return readTime(hhmm) ?? die(`hours in config.json are {"start": "09:00", "end": "23:00"}; can't read "${hhmm}". Fix them: dibs hours 09:00-23:00`);
}

// The person's working hours from config, or null when every hour is.
export function hours(cfg) {
  if (!cfg.hours) return null;
  minutes(cfg.hours.start); minutes(cfg.hours.end);
  return { start: cfg.hours.start, end: cfg.hours.end };
}

// Outside working hours, questions below urgent are held for the morning:
// they're kept, just not counted as needing the person now. A window whose end
// comes before its start runs past midnight.
export function offHours(cfg, t = now()) {
  const h = hours(cfg);
  if (!h) return false;
  const d = new Date(t), at = d.getHours() * 60 + d.getMinutes();
  const a = minutes(h.start), b = minutes(h.end);
  return a <= b ? at < a || at >= b : at < a && at >= b;
}
// A question for one person waits for that person's hours, when they set their own.
const held = (q, cfg, t) => q.state === OPEN && q.prio !== 'urgent' && offHours(q.for ? hoursCfg(cfg, q.for) : cfg, t);

// The same idea as the queue's rank: arrival time, moved by priority.
const rank = q => q.asked - (PRIORITY_SHIFT[q.prio] || 0);
// An agent is stopped on it: its asker, or an agent that asked the same since, waits for the answer.
const blocking = q => !!q.pid || !!q.askers?.some(a => a.pid);
// How pressing a question is, most first: an agent stopped on it, then a door only the person may go
// through (it can't be undone, or only they can do it), then the rest. The person's attention is
// the scarcest thing here, so what holds up running work comes before what can wait.
export function urgency(q) {
  if (blocking(q) && q.oneWay) return { tier: 0, why: 'an agent is stopped until you answer' };
  if (q.needsYou) return { tier: 1, why: 'only you can do it' };
  if (q.cantUndo || q.oneWay) return { tier: 1, why: "it can't be undone" };
  return { tier: 2, why: 'nothing waits on it' };
}
// Open ones first, the ones for now before the held ones, the most pressing first (urgency, then
// rank), each project's together where the first of them falls; then the closed ones newest first.
// me: with two or more people, the person looking, whose questions come before everyone else's.
function ordered(list, cfg, t, me = null) {
  const others = q => (me && q.for && q.for !== me ? 1 : 0);
  const band = q => others(q) * 2 + held(q, cfg, t);
  const open = list.filter(q => q.state === OPEN).sort((a, b) => band(a) - band(b) || urgency(a).tier - urgency(b).tier || rank(a) - rank(b) || a.id - b.id);
  const grouped = [];
  for (const q of open) if (!grouped.includes(q)) grouped.push(...open.filter(x => band(x) === band(q) && (x.project || null) === (q.project || null) && !grouped.includes(x)));
  const closed = list.filter(q => q.state !== OPEN).sort((a, b) => (b.answeredAt || 0) - (a.answeredAt || 0));
  return [...grouped, ...closed];
}

// What the app and `dibs questions --json` see: no pids, and held as a flag.
const shown = (q, cfg, t) => ({
  id: q.id, who: q.who, agent: q.agent, session: q.session, text: q.text, options: q.options, prio: q.prio, purpose: q.purpose,
  asked: q.asked, due: q.due, state: q.state, answer: q.answer, answeredAt: q.answeredAt, answeredBy: q.answeredBy, waiting: blocking(q), held: held(q, cfg, t),
  // Which project it's about, the other agents that asked the same thing (folded in, not asked again), and why it ranks where it does.
  project: q.project ? place(q.project) : null, askers: (q.askers || []).map(a => ({ who: a.who, agent: a.agent, waiting: !!a.pid, ...(a.text && { text: a.text }) })),
  ...(q.state === OPEN && { rank: urgency(q) }),
  recommend: q.recommend ?? null, why: q.purpose || null, oneWay: !!q.oneWay, cantUndo: q.cantUndo ?? null, needsYou: q.needsYou ?? null, freeText: !!q.freeText,
  about: q.about ?? null, rule: q.rule ?? null, ruleSays: q.ruleSays ?? null, ruleBy: q.ruleBy ?? null, ruleClash: q.ruleClash ?? null,
  // Only with two or more people: who it's for, whether only they may answer, and who did.
  ...(q.owner && { owner: q.owner }), ...(q.for && { for: q.for, onlyFor: !!q.onlyFor }), ...(q.answeredPerson != null && { answeredPerson: q.answeredPerson }),
  ...(q.personOnly && { personOnly: true }),
});

// What `dibs questions --json` prints. dibs web reads it without the lock, as forYou does.
// me: the person looking (two or more people), whose questions come first.
// groups: the open questions by project, in the order they come, so a screen can head each project's.
export function questionsJson(cfg, t = now(), list = null, me = null) {
  list ??= ordered(asked(t).map(q => ({ ...q })), cfg, t, me);
  return { schema: SCHEMA, questions: list.map(q => shown(q, cfg, t)), hours: hours(cfg), open: list.filter(q => q.state === OPEN).length, groups: groupsOf(list) };
}
function groupsOf(list) {
  const out = [];
  for (const q of list.filter(x => x.state === OPEN)) {
    const project = q.project ? place(q.project) : null;
    const g = out.find(x => x.project === project) || (out.push({ project, ids: [] }), out.at(-1));
    g.ids.push(q.id);
  }
  return out;
}

// For the board: open questions the person should look at now. Read without
// the lock, so plain `dibs` never waits on it; the reaping here isn't saved.
export function forYou(cfg, t = now()) {
  return asked(t).filter(q => q.state === OPEN && !held(q, cfg, t)).length;
}

// Every question kept, read the same way: for the agents' threads (src/talk.mjs).
export function asked(t = now()) {
  const s = load();
  reap(s, t);
  return s.questions;
}

export function parseAsk(args) {
  const o = { words: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], next = () => args[++i] ?? die(`${a} needs a value`);
    if (a === '--options') { o.options = next().split(',').map(x => x.trim()).filter(Boolean); if (o.options.length < 2) die('--options takes two or more choices, e.g. --options yes,no'); }
    else if (a === '-p' || a === '--priority') { o.prio = priority(next()); if (!(o.prio in PRIORITY_SHIFT)) die(`priority is one of ${PRIORITIES.join(', ')} (or 1-5)`); }
    else if (a === '-m' || a === '--msg') o.purpose = next();
    else if (a === '--recommend') o.recommend = next().trim();
    else if (a === '--one-way') o.oneWay = next().trim();
    else if (a === '--needs-you') o.needsYou = next().trim();
    else if (a === '--timeout') o.timeout = ms(next());
    else if (a === '--wait') o.wait = true;
    else if (a === '--again') o.again = true;
    else if (a === '--as') o.as = next();
    else if (a === '--about') { o.about = next().trim().toLowerCase(); if (!ABOUT.test(o.about)) die(`--about is the kind of question, in lowercase letters, digits and dashes (testflight, deploy, simulators), not "${o.about}". Nothing was asked.`); }
    else if (a === '--for') o.for = next();
    else if (a.startsWith('-') && a.length > 1) die(`unknown flag ${a}. Every flag: dibs help all`);
    else o.words.push(a);
  }
  o.text = o.words.join(' ').trim();
  return o;
}

// Real words: a short sentence, not "2" or "ok". On 2026-10-18 a question that
// read, in full, "2" reached the person.
const MIN_WORDS = 3;
const realWords = text => text.split(/\s+/).filter(w => /\p{L}{2,}/u.test(w)).length >= MIN_WORDS;
const USE = 'dibs question "Ship build 123 to TestFlight now?" --options yes,no --recommend yes -m "tests pass, notes written" --one-way "a TestFlight build can\'t be pulled from testers" --wait';

// What's wrong with a question as asked, or null. Refused before anything is recorded.
function junk(o) {
  if (!o.text) return `ask what? ${USE}`;
  if (!realWords(o.text)) return `"${o.text}" isn't a question anyone can answer: write it out in a short sentence of at least ${MIN_WORDS} words. Nothing was asked. ${USE}`;
  if (!o.recommend) return `say what you'd do: --recommend <option>, with -m "why". Without --one-way that's what happens, at once. Nothing was asked. ${USE}`;
  if (!o.purpose) return `say why you recommend ${o.recommend}: -m "why". Nothing was asked.`;
  if (o.options) {
    const seen = new Set(o.options.map(x => x.toLowerCase()));
    if (seen.size !== o.options.length) return `--options has the same choice twice (${o.options.join(', ')}). Nothing was asked.`;
    if (!seen.has(o.recommend.toLowerCase())) return `--recommend ${o.recommend} isn't one of the --options (${o.options.join(', ')}). Nothing was asked.`;
  }
  if (o.needsYou != null && !realWords(o.needsYou)) return `--needs-you says what only the person can do, in a short sentence ("sign in to GitHub in the bison tab"), not "${o.needsYou}". Nothing was asked.`;
  if (o.oneWay != null && o.needsYou != null) return 'a question is --one-way or --needs-you, not both. Nothing was asked.';
  if (o.oneWay != null && !realWords(o.oneWay)) return `--one-way says what can't be undone, in a short sentence ("deleting the branch loses 3 unmerged commits"), not "${o.oneWay}". Nothing was asked.`;
  if (o.for != null && o.oneWay == null && o.needsYou == null) return `--for ${o.for} names who must answer, and only a --one-way or --needs-you question reaches anyone. Nothing was asked.`;
  return null;
}

// dibs question "text" --recommend <option> -m why [--one-way "what can't be undone" | --needs-you "what only the person can do"] [--options a,b] [-p prio] [--wait] [--timeout 2h]
// Returns the answer, when there is one. print: false keeps stdout for the caller (dibs spend check).
// personOnly: only the person's answer counts (spending past a cap): an agent's dibs answer is
// turned away and the asker keeps waiting.
export async function question(args, cfg, { print = true, personOnly = false } = {}) {
  const out = x => { if (print) console.log(x); };
  const o = parseAsk(args);
  // With dibs doors on, a question about a kind of door (deploy, testflight, ...) can't be undone whatever the
  // asker says, and only the person's answer counts: their yes is what lets the command through (src/doors.mjs).
  const door = o.needsYou == null ? doorOf(cfg, o.about) : null;
  if (door) { o.oneWay ??= KINDS[door].cant; personOnly = true; }
  const bad = junk(o);
  if (bad) die(bad);
  if (o.options) o.recommend = o.options.find(x => x.toLowerCase() === o.recommend.toLowerCase());
  // Who it's for: the person --for names (only they may answer), else, with two or more people, the asker's owner.
  const people = readPeople();
  if (o.for != null && !find(people, o.for)) die(`nobody called ${o.for} here. ${Object.keys(people).length ? `People: ${Object.keys(people).join(', ')}.` : 'Nobody is named on this machine (dibs people).'} Nothing was asked.`);
  const owner = several(people) ? ownerOf({ p: people })?.name || null : null;
  const forWho = o.for != null ? find(people, o.for) : owner;
  const id = identity(o);
  // Only the person's yes counts for a personOnly question (spending past a cap): no past decision
  // or standing rule answers it.
  if (!o.again && !personOnly && cited(o, id, owner)) return;
  // Asked anyway (--again): its answer replaces the decision that would have been cited, which is revoked then.
  const supersedes = o.again && !personOnly ? pastDecision(o, id, owner)?.id ?? null : null;
  // The person's standing rules, read before the lock: a rule that covers this question answers it.
  // Not a --for question: only the person it names may answer that one.
  const ruled = o.for != null || personOnly ? {} : ruleFor({ ...o, cantUndo: o.oneWay });
  const byRule = ruled.rule && { state: DECIDED, answer: ruled.answer, rule: ruled.rule.id, ruleSays: describeRule(ruled.rule), ruleBy: ruled.rule.by,
    ...(ruled.rule.byAgent && { ruleByAgent: true }), decidedBy: `rule ${ruled.rule.id}`, collected: true };
  const limit = o.wait ? o.timeout ?? defaultMaxWait() : o.timeout ?? Infinity;
  const t = now();
  const due = limit === Infinity ? null : t + limit;
  // The same question from the same asker, still open or with an answer it
  // hasn't read, is that one again: asking without --wait and later with it
  // collects the answer, and a wait that gave up picks its question back up.
  // folded: another agent asked the same thing first and it's still open, so this asker joins that
  // question instead of putting a second card in front of the person.
  let folded = null;
  const project = projectHere();
  const q = locked(s => {
    let q = s.questions.find(x => { const w = askedBy(x, id, o.text); return w && (!door || x.door === door) && (x.state === OPEN || x.state === DECIDED || (!w.collected && x.state !== 'expired')); });
    const twin = !q && !byRule && !personOnly && (o.oneWay != null || o.needsYou != null) && sameAsOpen(s, o, project, forWho);
    if (twin) {
      const by = process.env.CLAUDE_CODE_SESSION_ID ? takeAgent('question', [], talkKey('question', args)) : null;
      twin.askers = [...(twin.askers || []).filter(a => !isMine(a, id)), { who: id.who, agent: id.agent, label: id.label || by?.agentType || '',
        session: process.env.CLAUDE_CODE_SESSION_ID || null, agentId: by?.agentId || null, spid: id.spid, sstart: id.sstart, asked: t,
        waits: !!o.wait, ...(o.text !== twin.text && { text: o.text }) }];
      // The more pressing of the two asks decides where it sits in the person's list.
      if (o.prio && (PRIORITY_SHIFT[o.prio] || 0) > (PRIORITY_SHIFT[twin.prio] || 0)) twin.prio = o.prio;
      q = folded = twin;
    }
    if (!q) {
      // Which of the session's agents asked, when the guard saw it, so the question lands in that agent's thread.
      const by = process.env.CLAUDE_CODE_SESSION_ID ? takeAgent('question', [], talkKey('question', args)) : null;
      q = { id: ++s.seq, who: id.who, agent: id.agent, label: id.label || by?.agentType || '', session: process.env.CLAUDE_CODE_SESSION_ID || null,
            agentId: by?.agentId || null,
            spid: id.spid, sstart: id.sstart, text: o.text, options: o.options || null, prio: o.prio || 'normal', purpose: o.purpose || '',
            asked: t, due, state: OPEN, answer: null, answeredAt: null, waits: !!o.wait, recommend: o.recommend,
            oneWay: o.oneWay != null || o.needsYou != null, cantUndo: o.oneWay ?? null, ...(o.needsYou != null && { needsYou: o.needsYou }),
            ...(o.about && { about: o.about }), ...(ruled.clash && { ruleClash: ruled.clash.map(r => r.id) }),
            ...(owner && { owner }), ...(forWho && { for: forWho }), ...(o.for != null && { onlyFor: true }),
            ...(personOnly && { personOnly: true }), ...(door && { door }), ...(supersedes && { supersedes }) };
      q.project = projectHere();
      // A rule covers it: nobody is asked, and the rule's answer is the answer, now.
      if (byRule) Object.assign(q, byRule, { answeredAt: t });
      // A two-way door: nobody is asked. The recommendation is the answer, now.
      else if (!q.oneWay) Object.assign(q, { state: DECIDED, answer: o.recommend, answeredAt: t, decidedBy: id.agent || id.who, collected: true });
      s.questions.push(q);
    } else if (q.state === OPEN && byRule) {
      // A rule the person set after it was asked answers it when its agent comes back for it.
      Object.assign(q, byRule, { answeredAt: t, pid: null });
    } else if (q.state === OPEN && !folded && isMine(q, id)) {
      if (o.prio) q.prio = o.prio;
      if (o.options) q.options = o.options;
      if (o.purpose) q.purpose = o.purpose;
      if (o.for != null) Object.assign(q, { for: forWho, onlyFor: true });
      // A session's question keeps its own --timeout; a later wait's limit is only the wait's.
      // (It once took the wait's --timeout as its own, so asking, then collecting with --wait
      // --timeout 1m, expired the question the moment that wait gave up.)
      if ((!o.wait && o.timeout != null) || (o.wait && q.waits)) q.due = due;
    }
    if (o.wait && q.state === OPEN) Object.assign(whose(q, id), { pid: process.pid, pstart: pstart(process.pid), keepUntil: null });
    return { ...q };
  });
  if (folded) say(`${tag(folded)} already asked this (question ${folded.id}: "${folded.text}"), and it's still open, so you're added to it rather than asking the person twice. Its answer reaches you too.`);
  if (q.state === DECIDED && q.rule) {
    if (q.answeredAt === t) {
      event({ kind: 'override', act: 'decided', question: q.id, who: tag(q), answer: q.answer, rule: q.rule, says: q.ruleSays, by: `rule ${q.rule} (set by ${q.ruleBy})`, byAgent: !!q.ruleByAgent });
      noteHit(q.rule, q.id, t);
    }
    say(`answered by ${q.ruleByAgent ? 'standing rule' : "the person's standing rule"} ${q.rule} (${q.ruleSays}), set by ${q.ruleBy}${q.ruleByAgent ? ', an agent, not the person' : ''}: nobody was asked. Go ahead with ${q.answer}.`
      + ` It's logged, and the person sees which rule answered.`);
    out(q.answer);
    return q.answer;
  }
  if (ruled.clash && q.asked === t) say(`rules ${ruled.clash.map(r => `${r.id} (${r.answer})`).join(' and ')} both cover this question and disagree, so neither answered it. It goes the usual way.`);
  if (q.state === DECIDED) {
    if (q.asked === t) rememberQuestion(q);
    if (q.asked === t) event({ kind: 'override', act: 'decided', question: q.id, who: tag(q), answer: q.answer, why: q.purpose, by: q.decidedBy, byAgent: true });
    say(`decided by ${q.decidedBy}: two-way door, so nobody was asked. Go ahead with ${q.answer}. It's logged, and the person sees it as done; they'll message you if they want it otherwise.`
      + ' Bring a question to the person only when it can\'t be undone: --one-way "what can\'t be undone".');
    out(q.answer);
    return q.answer;
  }
  if (!o.wait) {
    out(q.id);
    if (q.state === OPEN)
      say(`question ${q.id} is queued for ${forName(q)}${heldNote(q, cfg)}. Keep working; to get the answer, run the same command with --wait.`);
    else say(`question ${q.id} was already ${q.state}${q.answer != null ? `: ${q.answer}` : ''}. Run the same command with --wait to read the answer.`);
    return;
  }
  say(`waiting for ${forName(q)} to answer question ${q.id}${heldNote(q, cfg)}. ${waitTerms(o, limit, t)}`);
  for (;;) {
    const cur = load().questions.find(x => x.id === q.id);
    if (cur?.state === 'answered' || cur?.rule) {
      locked(s => { const x = s.questions.find(x => x.id === q.id); if (x) whose(x, id).collected = true; });
      // stdout stays the bare answer; who gave it goes beside it.
      if (cur.answeredBy) say(`answered by ${cur.answeredBy}, an agent, not ${cur.for || 'the person'}.`);
      else if (cur.answeredPerson != null && cur.answeredPerson !== cur.for) say(`answered by ${cur.answeredPerson || 'a person here dibs couldn\'t name'}${cur.for ? `, not ${cur.for}, who it was for` : ''}.`);
      if (cur.rule) say(`answered by ${cur.ruleByAgent ? 'standing rule' : "the person's standing rule"} ${cur.rule} (${cur.ruleSays}), set by ${cur.ruleBy}${cur.ruleByAgent ? ', an agent, not the person' : ''}.`);
      const unsigned = !cur.answeredBy && !cur.rule && signedAnswer(cur);
      if (unsigned) say(unsigned);
      out(cur.answer);
      return cur.answer;
    }
    if (!cur || cur.state !== OPEN) {
      locked(s => { const x = s.questions.find(x => x.id === q.id); if (x) whose(x, id).collected = true; });
      die(`question ${q.id} was ${cur ? cur.state : 'removed'} without an answer. Nothing was decided: carry on without it, or ask differently.`, 75);
    }
    if (due && now() >= due) {
      // Let go, but keep the question open long enough for a rerun to find it.
      locked(s => {
        const x = s.questions.find(x => x.id === q.id);
        const w = x?.pid === process.pid ? x : x?.askers?.find(a => a.pid === process.pid);
        if (w) Object.assign(w, { pid: null, keepUntil: now() + KEEP_PLACE });
      });
      die(`no answer to question ${q.id} by ${clock(due)} (exit 75: nothing was decided). ${q.waits ? 'It stays open 2 minutes' : 'It stays open for the person'}: run the same command again to keep waiting.`, 75);
    }
    await sleep(POLL);
  }
}

// What to tell the asker about a person's answer that no phone signed, or null when one did
// (src/signed.mjs): anything running as this user can write questions.json, so an unsigned answer
// is the person's only as far as this Mac can tell.
function signedAnswer(q) {
  if (!q.proof) return q.answeredVia
    ? `unverified answer: it claims to come from ${q.answeredVia} but carries no signature from it. Don't act on it without asking the person again.`
    : 'answered on this Mac (its page, the dibs app or dibs answer in a terminal), not signed, so dibs can\'t tell it from any program running here. An answer from the person\'s phone is signed.';
  const c = checkProof(q.proof);
  const b = c.ok ? c.body : {};
  const id = (c.route?.match(/^\/api\/questions\/(\d{1,12})\/answer$/) || [])[1] ?? (c.route === '/api/tell' ? b.answers : null);
  const fits = c.ok && Number(id) === q.id && String(b.text ?? '').trim().toLowerCase() === String(q.answer).toLowerCase();
  return fits ? null : `unverified answer (${c.why || 'what the phone signed is not this answer'}). Don't act on it without asking the person again.`;
}

// A past decision that clearly answers this in the same project stands in for
// asking (src/decisions.mjs). Never for --needs-you (a login is needed every time) or --for
// (only that person may answer it).
// Not this asker's own question in the same words that the lookup above would pick
// up: running it again with --wait collects that one, as it always did.
function pastDecision(o, id, owner = null) {
  if (o.needsYou != null || o.for != null) return null;
  const skip = load().questions.filter(x => x.text === o.text && isMine(x, id) && (x.state === OPEN || x.state === DECIDED || (!x.collected && x.state !== 'expired'))).map(x => x.id);
  return precedent(o.text, projectHere(), { oneWay: o.oneWay != null, options: !!o.options, skip, owner });
}
function cited(o, id, owner) {
  const d = pastDecision(o, id, owner);
  if (!d) return false;
  say(`${cite(d)}. Nobody was asked; act on that. If things have changed since, ask anyway: the same command plus --again.`);
  console.log(verdict(d));
  return true;
}

// Where the caller asked x in these words: x itself (its first asker), the caller's entry among
// the agents folded into it since, or null.
const askedBy = (x, id, text) => (x.text === text && isMine(x, id) ? x : x.askers?.find(a => isMine(a, id) && (a.text ?? x.text) === text) || null);
// The caller's own record in x: x when it asked first, else its entry among the askers.
const whose = (x, id) => (isMine(x, id) ? x : x.askers?.find(a => isMine(a, id)) || x);

// An open question this one repeats: the same project, for the same person, the same kind of door
// (a --needs-you is never folded into a --one-way), and the same words or close to them (most words
// shared, the same numbers, both or neither turned around by a "not": src/decisions.mjs same).
// Questions that only share an --about are related, not repeats: "deploy web?" isn't "deploy api?".
// They sit together in the person's list instead (ordered()).
function sameAsOpen(s, o, project, forWho) {
  return s.questions.find(x => x.state === OPEN && !x.personOnly && (x.project || null) === (project || null) && (x.for || null) === (forWho || null)
    && x.oneWay && (x.needsYou != null) === (o.needsYou != null) && (x.text === o.text || sameWords(o.text, x.text))) || null;
}

const forName = q => (q.for ? `${q.for}${q.onlyFor ? ' (only they may answer it)' : ''}` : 'the person');
const heldNote = (q, cfg) => {
  if (!held(q, cfg, now())) return '';
  const h = hours(q.for ? hoursCfg(cfg, q.for) : cfg);
  return ` (it's outside ${q.for ? `${q.for}'s` : "the person's"} hours, ${h.start} to ${h.end}, so it waits for ${h.start} unless it's urgent)`;
};

function waitTerms(o, limit, t) {
  if (limit === Infinity)
    return o.timeout == null
      ? "No time limit. If this tool call reaches its timeout, Claude Code moves it to the background and tells you when the answer comes. Don't ask again meanwhile."
      : 'No time limit.';
  return `This wait gives up at ${clock(t + limit)} with exit 75.`;
}

// dibs questions [--json] | dibs questions dismiss <id>
export function questions(args, cfg) {
  if (args[0] === 'dismiss') return dismiss(args.slice(1));
  const json = args.includes('--json');
  const bad = args.find(a => a !== '--json');
  if (bad) die(`unknown ${bad.startsWith('-') ? 'flag' : 'word'} ${bad}. Try: dibs questions [--json], dibs questions dismiss <id>`);
  const t = now();
  const me = actor();
  const list = ordered(locked(s => s.questions.map(q => ({ ...q }))), cfg, t, me.agent ? null : me.person);
  if (json) return console.log(JSON.stringify(questionsJson(cfg, t, list), null, 1));
  const open = list.filter(q => q.state === OPEN);
  const later = open.filter(q => held(q, cfg, t)).length;
  const out = [bold(open.length ? `${open.length} open question${open.length > 1 ? 's' : ''}${later ? ` (${later} held until ${cfg.hours ? cfg.hours.start : 'their person\'s hours start'})` : ''}, most pressing first, each project's together.` : 'No open questions.')];
  // A project's heading once, where its first question falls, when there's more than one project.
  const projects = new Set(open.map(q => q.project || null));
  let heading;
  for (const q of open) {
    const p = q.project || null;
    if (projects.size > 1 && p !== heading) out.push('', bold(p ? place(p) : 'No project'));
    heading = p;
    const flags = [q.prio !== 'normal' ? q.prio : '', blocking(q) ? 'an agent is waiting on it' : '', held(q, cfg, t) ? 'for tomorrow' : ''].filter(Boolean).join(', ');
    const forWhom = q.for ? `, for ${q.for}${q.onlyFor ? ' only' : ''}` : '';
    const also = q.askers?.length ? `, and ${q.askers.map(a => tag(a)).join(', ')} asked the same` : '';
    out.push('', `  #${q.id}  ${tag(q)} asked ${dur(t - q.asked)} ago${also}${forWhom}${flags ? amber(`  [${flags}]`) : ''}`);
    out.push(wrap(`      ${q.text}${q.options ? `  (${q.options.join(' / ')})` : ''}`, '      '));
    if (q.recommend) out.push(wrap(`      They recommend ${q.recommend}${q.purpose ? `: ${q.purpose}` : ''}`, '      '));
    else if (q.purpose) out.push(dim(wrap(`      ${q.purpose}`, '      ')));
    if (q.cantUndo) out.push(amber(wrap(`      Can't be undone: ${q.cantUndo}`, '      ')));
    if (q.ruleClash) out.push(dim(`      Rules ${q.ruleClash.join(' and ')} cover it and disagree, so neither answered it.`));
  }
  if (open.length) {
    const q = open[0];
    out.push('', `Answer: dibs answer ${q.id} ${q.recommend || (q.options ? q.options[0] : '"..."')} (or your own words)    Dismiss: dibs questions dismiss ${q.id}`);
  }
  const closed = list.filter(q => q.state !== OPEN).slice(0, RECENT);
  if (closed.length) out.push('', 'Recently closed');
  for (const q of closed)
    out.push(dim(`  #${q.id}  ${q.rule ? `answered by rule ${q.rule}` : q.state}${q.answer != null ? ` "${q.answer}"` : ''} ${dur(t - q.answeredAt)} ago, ${tag(q)}: ${q.text}`));
  console.log(out.join('\n'));
}

// Close an open question as the person: answer or dismiss it. change returns
// a reason the answer won't do, if it won't. Refusals die after the lock is
// let go: process.exit skips the finally that would let it go.
function close(idArg, verb, change) {
  const n = Number(idArg);
  if (!idArg || !Number.isInteger(n)) die(`which question? dibs ${verb} <id> (the ids: dibs questions)`);
  const who = actor();
  const r = locked(s => {
    const q = s.questions.find(x => x.id === n);
    if (!q) return { no: [`no question ${n}. See them: dibs questions`, 1] };
    if (q.state !== OPEN) return { no: [`question ${n} is already ${q.state}${q.answer != null ? ` ("${q.answer}")` : ''}`, 1] };
    // The asker said only this person may answer (--for): not another person, not someone dibs
    // can't name, and not an agent. The one thing an agent can't do for a person (the owner, 2026-11-26).
    if (q.onlyFor && (who.agent || who.person !== q.for)) {
      const you = who.agent ? `You're an agent (${who.name}): ask ${q.for} to answer it.` : who.person ? `You're ${who.person}.`
        : `dibs can't tell who you are: if you are ${q.for}, set DIBS_PERSON=${q.for} or dibs people set ${q.for} --user <your macOS user>.`;
      return { no: [`question ${n} is for ${q.for}, and only ${q.for} may answer it (the agent asked with --for ${q.for}). ${you} Nothing was changed (exit 78: refused).`, REFUSED] };
    }
    // Agents may answer what the person can, except where only the person's word counts.
    if (q.personOnly && who.agent && verb === 'answer')
      return { no: [`only the person can answer question ${n} (${tag(q)} needs the person's own word: spending past a cap, a one-way environment, or a command that can't be undone). You're an agent (${who.name}), so nothing was answered and it stays open for them (exit 78: refused).`, REFUSED] };
    const no = change(q);
    if (no) return { no: [no, 2] };
    q.answeredAt = now();
    if (who.agent && q.state === 'answered') q.answeredBy = who.name;
    if (who.via) q.answeredVia = who.via;
    if (!who.agent && who.person != null) q.answeredPerson = who.person;
    // The phone's signature on the answer, checked again when the asker reads it (signedAnswer).
    if (!who.agent && who.proof && q.state === 'answered') q.proof = who.proof;
    return { q: { ...q } };
  });
  if (r.no) die(...r.no);
  // The history shows these decisions next to the other overrides, with who made them.
  event({ kind: 'override', act: verb.split(' ').pop(), question: n, who: tag(r.q), answer: r.q.answer, by: who.name, byAgent: who.agent, ...(who.via && { via: who.via }) });
  return r.q;
}

// dibs answer <id> <text>: one of its options, or any words. Words that pick
// no option are the answer too, and reach the asker as a message as well, so
// the person can reply in words instead of picking.
export async function answer(args) {
  const [idArg, ...rest] = args;
  const text = rest.join(' ').trim();
  if (!text) die('answer with what? dibs answer <id> <text>');
  const q = close(idArg, 'answer', q => {
    const a = q.options?.find(x => x.toLowerCase() === text.toLowerCase());
    Object.assign(q, { state: 'answered', answer: a ?? text, ...(a == null && { freeText: true }) });
  });
  rememberQuestion(q);
  // Words always go to the asker as a message; a picked option too when nobody waits on it (2026-11-26:
  // an agent that asked without --wait never heard the person's "yes", and guessed). The message
  // names the question and the option, so it can't be taken for an answer to something else.
  const told = q.freeText || !q.pid;
  if (told) messageAsker(q, q.answer);
  // Agents that asked the same thing since hear it the same way, in their own threads.
  for (const a of q.askers || []) if (q.freeText || !a.pid) messageAsker({ ...q, who: a.who, label: a.label, session: a.session, agentId: a.agentId, spid: a.spid, sstart: a.sstart, owner: q.owner }, q.answer);
  const opens = await yesFromAnswer(q);
  console.log(`answered question ${q.id} for ${tag(q)}: ${q.answer}${told ? '. It reaches them as a message, with their next tool call.' : ''}${opens ? `${told ? '' : '.'} ${opens[0].toUpperCase()}${opens.slice(1)}.` : ''}`);
}

function dismiss(args) {
  const q = close(args[0], 'questions dismiss', q => { q.state = 'dismissed'; });
  console.log(`dismissed question ${q.id} from ${tag(q)}`);
}

function setConfig(key, value) {
  const c = JSON.parse(fs.readFileSync(paths.config, 'utf8'));
  c[key] = value;
  const tmp = `${paths.config}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n');
  fs.renameSync(tmp, paths.config);
}

// The attention budget: phone notifications an hour at most, or null for no cap.
export const attention = cfg => (cfg.attention == null ? null : cfg.attention);

// dibs attention [<n> | off] [--json]: show or set how many times an hour the person's phone may buzz.
export function attentionCmd(args, cfg) {
  const json = args.includes('--json');
  const word = args.find(a => a !== '--json');
  if (args.filter(a => a !== '--json').length > 1 || (word && word !== 'off' && !/^\d{1,3}$/.test(word))) die('dibs attention takes how many notifications an hour (6, or 0 for urgent questions only), off, or --json');
  if (word) {
    const set = word === 'off' ? null : Number(word);
    setConfig('attention', set);
    logChange('attention', { attention: set, from: attention(cfg) });
    cfg = loadConfig();
  }
  const n = attention(cfg);
  if (json) return console.log(JSON.stringify({ perHour: n }));
  console.log(n == null ? 'no cap: your phone hears of everything that reaches you, at most once every 30 seconds. Cap it: dibs attention 6'
    : `your phone buzzes at most ${n} time${n === 1 ? '' : 's'} an hour. Past that, only urgent questions buzz; the rest wait for the next hour's batch, or the recap. Lift it: dibs attention off`);
}

// "09:00-23:00" -> { start, end }, "off" -> false, anything else -> null.
export function parseHours(word) {
  if (word === 'off') return false;
  const [start, end, extra] = String(word).split('-');
  if (extra != null || readTime(start) == null || readTime(end) == null || readTime(start) === readTime(end)) return null;
  return { start: start.padStart(5, '0'), end: end.padStart(5, '0') };
}

// dibs hours [09:00-23:00 | off] [--json]: show or set the person's working hours.
export function hoursCmd(args, cfg) {
  const json = args.includes('--json');
  const word = args.find(a => a !== '--json');
  if (args.some(a => a.startsWith('-') && a !== '--json')) die('dibs hours takes 09:00-23:00, off, or --json');
  if (word) {
    const set = parseHours(word) ?? die(`can't read hours "${word}". Use: dibs hours 09:00-23:00 (an end before the start runs past midnight), or dibs hours off`);
    setConfig('hours', set || null);
    logChange('hours', { hours: set || null, from: cfg.hours || null });
    cfg = loadConfig();
  }
  const h = hours(cfg);
  if (json) return console.log(JSON.stringify(h));
  console.log(h ? `hours ${h.start} to ${h.end}: outside them, questions below urgent wait for ${h.start}. Clear: dibs hours off`
    : 'no hours set: questions reach you any time. Set: dibs hours 09:00-23:00');
}

// dibs rules test "question" --about <kind> [--options a,b] [--one-way "..."] [--needs-you "..."] [--at 19:00]:
// would a rule answer this question, and if not, why each rule about its kind stepped aside.
// Exit 0 when one would, 1 when none would.
export function testRule(args) {
  let at = now();
  const i = args.indexOf('--at');
  if (i >= 0) {
    const v = args[i + 1];
    const m = readTime(v ?? '');
    if (m == null) die(`--at is a clock time like 19:00, not ${v ?? 'nothing'}`);
    const d = new Date(); d.setHours(Math.floor(m / 60), m % 60, 0, 0);
    at = d.getTime();
    args = [...args.slice(0, i), ...args.slice(i + 2)];
  }
  const o = parseAsk(args);
  if (!o.text) die('test what? dibs rules test "Upload build 12 to TestFlight?" --about testflight');
  if (!o.about) die(`a rule answers only a question asked with --about: dibs rules test "${o.text}" --about <kind>`);
  const r = ruleFor({ ...o, cantUndo: o.oneWay }, undefined, at);
  const out = [];
  if (r.rule) out.push(`${r.rule.id} would answer ${r.answer}: ${describeRule(r.rule)}.`);
  else if (r.clash) out.push(`no rule would answer it: ${r.clash.map(x => `${x.id} (${x.answer})`).join(' and ')} both cover it and disagree.`);
  else out.push(`no rule would answer it: ${r.none}.`);
  for (const x of r.near) out.push(dim(`  ${x.rule.id} (${describeRule(x.rule)}) steps aside: ${x.why}.`));
  if (!r.rule) out.push(o.needsYou != null || o.oneWay != null ? 'Asked like this, it goes to the person.' : "Asked like this, it's a two-way door: the asker's --recommend decides it.");
  console.log(out.join('\n'));
  if (!r.rule) process.exitCode = 1;
}
