// Decisions agents can look up, so nobody asks the person the same thing twice.
// Every question the person (or an agent for them) answered, every two-way door an
// agent walked through, and every decision recorded with `dibs decide`, kept for
// good: questions.json forgets its closed questions after a week, this doesn't.
//
// Each decision belongs to a project (src/files.mjs projectKey: the repo's origin,
// the same in every clone and worktree, else the folder), or to every project.
// `dibs question` looks here first and, when a past decision clearly says the same
// thing for the same project, hands that back instead of asking. "Clearly" is
// strict on purpose: citing the wrong decision does more harm than asking again.
// A revoked decision stays in the file for the record and is never cited again.
//
// Its own file and lock, like questions.json: the page polls it and it never
// decides who runs next.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOME } from './config.mjs';
import { actor, logChange } from './owner.mjs';
import { projectKey } from './files.mjs';
import { words } from './answers.mjs';
import { underLock, commit } from './lock.mjs';
import { die, now, say, fakeFull } from './util.mjs';
import { bold, dim, wrap } from './style.mjs';
import { readJSON } from './durable.mjs';

const FILE = path.join(HOME, 'decisions.json');
const LOCK = path.join(HOME, 'decisions.lock');
const LOCK_WAIT = 15e3;
// A decision is a few hundred bytes, and every new session's primer reads the
// file. Two-way doors can come by the dozen a day, so past this many the oldest
// agents' and revoked ones go first; the person's own go only when nothing else is left.
const KEEP = 2000;
// A match shares at least this many words, and this share of all the words in
// either: "Delete the release branch now?" doesn't answer "Delete the staging branch now?" (3 of 5).
const MIN_SHARED = 2;
const CLOSE = 0.7;
// Words that turn a question around, which the docs' stop words drop.
const NEGATION = /\b(not|no|never|don't|dont|without|stop|skip)\b/;
// dibs decisions shows this many unless --all.
const SHOWN = 20;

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

// Writes are renames, so reading without the lock always sees a whole file.
function load() {
  let s = {};
  try { s = readJSON(FILE); } catch (e) {
    if (e.code !== 'ENOENT') say(`${FILE} was unreadable (${e.message}); reading it as no decisions.`);
  }
  s.seq ||= 0; s.decisions ||= [];
  return s;
}

// The project the caller works in. A job sent from another machine carries its
// sender's (src/worker.mjs sets DIBS_REPO), since its copy has no .git.
export const projectHere = () => process.env.DIBS_REPO || projectKey(process.cwd());

// A project as people read it: no scheme, no credentials, no .git, ~ for home.
export function place(key) {
  if (!key) return 'every project';
  const home = os.homedir();
  if (key.startsWith(home + path.sep)) return `~${key.slice(home.length)}`;
  return key.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '').replace(/^([^/:]+):(?!\d)/, '$1/').replace(/\.git$/, '');
}

// Keep one decision. d: { text, answer, why, by, byAgent, via, project, tags, kind, question }.
export function remember(d) {
  return locked(s => {
    const x = { id: ++s.seq, at: now(), tags: [], answer: null, why: null, question: null, ...d };
    s.decisions.push(x);
    // A question asked again (--again) and answered: the decision it would have been answered
    // from is taken back, so the newer answer is the only one cited.
    const old = d.supersedes && s.decisions.find(y => y.id === d.supersedes && !y.revoked);
    if (old) old.revoked = { at: x.at, by: x.by, why: `answered again: decision ${x.id}` };
    while (s.decisions.length > KEEP) {
      const i = s.decisions.findIndex(y => y.byAgent || y.revoked);
      s.decisions.splice(i < 0 ? 0 : i, 1);
    }
    return { ...x };
  });
}

// A question asked before dibs kept its project: its decision is listed, never cited,
// since no folder's project is this word.
const UNKNOWN = 'unknown project';

// What a closed question decided, kept as a decision: the person's answer (or an
// agent's for them), or a two-way door the asker walked through. The asker's reason
// stands as the why when the answer took their recommendation.
// A yes to one action isn't a decision: spending past a cap and a one-way environment
// (personOnly) ask every time, and a --needs-you question (approving one use of a secret, a
// login) is a thing only the person can do now. Kept, they read as precedent in dibs decisions.
// With several people, the one who answered is named, and a one-way door is cited only to
// agents of the same owner (precedent): jordan's yes doesn't stand in for sam's.
export function rememberQuestion(q) {
  if (q.personOnly || q.needsYou) return;
  try {
    const two = q.state === 'decided';
    const person = q.answeredPerson || 'the person';
    remember({ kind: two ? 'two-way' : 'answered', text: q.text, answer: q.answer, why: q.answer === q.recommend ? q.purpose || null : null,
      by: two ? q.decidedBy : q.answeredBy || (q.answeredVia ? `${person} via ${q.answeredVia}` : person),
      byAgent: two || !!q.answeredBy, project: q.project || UNKNOWN, question: q.id, ...(q.freeText && { freeText: true }),
      ...(q.owner && { owner: q.owner }), ...(q.supersedes && { supersedes: q.supersedes }) });
  } catch (e) {
    // The answer itself went through; only its copy in the log didn't.
    say(`the answer was given, but couldn't be kept as a decision (${e.message}).`);
  }
}

const tokens = text => new Set(words(text));
const numbers = set => [...set].filter(w => /\d/.test(w)).sort().join();
const negated = text => NEGATION.test(String(text).toLowerCase());

// Whether two texts ask the same thing: most words shared, the same numbers
// (build 123 isn't build 124), and both or neither turned around by a "not".
export function same(a, b) {
  const x = tokens(a), y = tokens(b);
  const both = [...x].filter(w => y.has(w)).length;
  return both >= MIN_SHARED && both / (x.size + y.size - both) >= CLOSE && numbers(x) === numbers(y) && negated(a) === negated(b);
}

const live = d => !d.revoked;
const inProject = (d, key) => d.project == null || d.project === key;

// The newest decision that clearly answers this question in this project, or null.
// A one-way door is for the person, so only what the person decided stands in for
// asking them. An answer in the person's own words is listed, never cited: those
// are often "not yet, ask me Monday". skip: question ids this asker already has,
// which it's collecting. options: the question offers options, so only a decision born
// from a question (an answer or a two-way door) stands in: a dibs decide sentence isn't one of them.
export function precedent(text, key, { oneWay = false, options = false, skip = [], owner = null } = {}) {
  return load().decisions.filter(d => live(d) && !d.freeText && inProject(d, key) && !(oneWay && d.byAgent) && !(oneWay && (d.owner || null) !== owner) && !(options && d.question == null)
    && !skip.includes(d.question) && same(text, d.text)).pop() || null;
}

const day = t => { const d = new Date(t); return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const verdict = d => d.answer ?? d.text;

// "decided on 11-20 by the person: yes, because ..." for the asker.
export const cite = d => `decided on ${day(d.at)} by ${d.by}: ${verdict(d)}${d.why ? `, because ${d.why}` : ''} (decision ${d.id}${d.answer != null ? `, on "${d.text}"` : ''})`;

// A plural is the word it counts: "friday deploys" finds "deploy on Fridays". Only in a
// search; whether a question is the same one stays word for word.
const stem = w => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const stems = text => new Set(words(text).map(stem));

// The best decisions for some words: each word found counts once, a rare one more
// than a common one (src/answers.mjs does the same over the docs).
function search(list, about) {
  const want = [...stems(about)];
  if (!want.length) return list;
  const has = list.map(d => stems(`${d.text} ${d.answer ?? ''} ${d.why ?? ''} ${(d.tags || []).join(' ')}`));
  const weight = new Map(want.map(w => [w, Math.log(1 + list.length / (1 + has.filter(s => s.has(w)).length))]));
  return list.map((d, i) => ({ d, score: want.reduce((n, w) => n + (has[i].has(w) ? weight.get(w) : 0), 0), hits: want.filter(w => has[i].has(w)).length }))
    .filter(x => x.hits >= Math.min(2, want.length))
    .sort((a, b) => b.score - a.score || b.d.at - a.d.at)
    .map(x => x.d);
}

// What the page, the phone and --json see: the project as people read it.
const shown = d => ({ id: d.id, text: d.text, answer: d.answer, why: d.why, by: d.by, byAgent: !!d.byAgent, at: d.at, kind: d.kind,
  project: place(d.project), everywhere: d.project == null, tags: d.tags || [], question: d.question, revoked: d.revoked || null });

// For GET /api/decisions: newest first, revoked ones marked.
export function decisionsJson({ about = '', key = null, all = true } = {}) {
  let list = load().decisions.filter(d => (all || live(d)) && (key == null || inProject(d, key))).reverse();
  if (about) list = search(list, about);
  return { decisions: list.map(shown) };
}

// dibs decide "use Postgres 16 for staging" -m why [--tags a,b] [--everywhere]
export function decide(args) {
  const o = { words: [], tags: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], next = () => args[++i] ?? die(`${a} needs a value`);
    if (a === '-m' || a === '--msg') o.why = next().trim();
    else if (a === '--tags') o.tags = next().split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    else if (a === '--everywhere') o.everywhere = true;
    else if (a.startsWith('-') && a.length > 1) die(`unknown flag ${a}. dibs decide "what was decided" -m "why" [--tags a,b] [--everywhere]`);
    else o.words.push(a);
  }
  const text = o.words.join(' ').trim();
  if (text.split(/\s+/).filter(w => /\p{L}{2,}/u.test(w)).length < 3)
    die(`say what was decided in a short sentence, e.g. dibs decide "use Postgres 16 for staging" -m "matches production". Nothing was kept.`);
  if (!o.why) die('say why: -m "why". The next agent reads it before going against it. Nothing was kept.');
  const who = actor();
  const d = remember({ kind: 'recorded', text, why: o.why, tags: o.tags, by: who.name, byAgent: who.agent, ...(who.via && { via: who.via }),
    project: o.everywhere ? null : projectHere() });
  logChange('decide', { decision: d.id, text });
  console.log(`decision ${d.id} kept for ${place(d.project)}: ${text}. dibs question cites it instead of asking; dibs decisions revoke ${d.id} takes it back.`);
}

// dibs decisions [--about words] [--project] [--all] [--json] | dibs decisions revoke <id> [-m why]
export function decisions(args) {
  if (args[0] === 'revoke') return revoke(args.slice(1));
  const o = { about: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--about') o.about.push(args[++i] ?? die('--about needs words'));
    else if (a === '--project') o.project = true;
    else if (a === '--all') o.all = true;
    else if (a === '--json') o.json = true;
    else if (a.startsWith('-')) die(`unknown flag ${a}. Try: dibs decisions [--about words] [--project] [--all] [--json], dibs decisions revoke <id>`);
    else o.about.push(a);
  }
  const key = o.project ? projectHere() : null;
  const { decisions: list } = decisionsJson({ about: o.about.join(' '), key, all: !!o.all });
  if (o.json) return console.log(JSON.stringify({ decisions: list }, null, 1));
  const where = o.project ? ` for ${place(key)}` : '';
  if (!list.length) return console.log(o.about.length ? `No decision${where} matches "${o.about.join(' ')}".` : `No decisions${where} yet. Keep one: dibs decide "what was decided" -m "why"`);
  const out = [bold(`${list.length} decision${list.length > 1 ? 's' : ''}${where}${o.about.length ? `, closest to "${o.about.join(' ')}" first` : ', newest first'}.`)];
  for (const d of list.slice(0, o.all ? Infinity : SHOWN)) {
    out.push('', `  #${d.id}  ${day(d.at)} ${d.by}${d.revoked ? dim(`  [revoked ${day(d.revoked.at)} by ${d.revoked.by}]`) : ''}`);
    out.push(wrap(`      ${d.answer != null ? `${d.text} -> ${d.answer}` : d.text}`, '      '));
    if (d.why) out.push(dim(wrap(`      because ${d.why}`, '      ')));
    out.push(dim(`      ${d.project}${d.tags.length ? `  [${d.tags.join(', ')}]` : ''}`));
  }
  if (!o.all && list.length > SHOWN) out.push('', dim(`${list.length - SHOWN} more: dibs decisions --all`));
  out.push('', dim(`Take one back: dibs decisions revoke <id>. Keep one: dibs decide "..." -m why`));
  console.log(out.join('\n'));
}

function revoke(args) {
  const n = Number(args[0]);
  if (!Number.isInteger(n) || n < 1) die('which decision? dibs decisions revoke <id> (the ids: dibs decisions)');
  const mi = args.indexOf('-m');
  const why = mi > 0 ? args[mi + 1]?.trim() || null : null;
  const who = actor();
  const r = locked(s => {
    const d = s.decisions.find(x => x.id === n);
    if (!d) return { no: `no decision ${n}. See them: dibs decisions` };
    if (d.revoked) return { no: `decision ${n} was already revoked by ${d.revoked.by}` };
    d.revoked = { at: now(), by: who.name, why, ...(who.via && { via: who.via }) };
    return { d: { ...d } };
  });
  if (r.no) die(r.no, 1);
  logChange('revoke decision', { decision: n, text: r.d.text });
  console.log(`revoked decision ${n}: ${r.d.text}. It's never cited again; the next agent to ask gets a fresh answer.`);
}
