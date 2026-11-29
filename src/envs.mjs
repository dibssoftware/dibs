// Environments and accounts: env:staging, env:prod, account:asc, a test database, a
// logged-in browser profile. Each exists once per project, so it's leased like any
// resource (one holder per project at a time, given back when the command ends:
// ENV_RES in src/config.mjs), and each remembers what's on it. Two agents both
// deploying to staging used to find out what the other put there only when
// something broke.
//
// Every lease end on one is written down: dibs run's command and exit code, a hold's
// length, or the holder's own words (dibs env staging left "deployed web@1a2b3c"),
// with who and when. The end is seen inside withState (src/state.mjs), however the
// lease ended, crash and expiry included, and written here once the state lock is
// free. The next agent to lease it is told what's there before its command starts.
//
// A project names its environments in .dibs.json, and the machine's config.json names
// ones every project has:
//   "envs": { "staging": { "about": "https://staging.example.com" },
//             "prod": { "oneWay": "deploys reach paying users" }, "account:asc": {} }
// A name without a colon is env:<name>. oneWay: leasing it needs the person's yes
// (dibs question --one-way), each time, unless a standing rule covers it (ruleAnswer).
//
// Its own file and lock, never state.json's: nothing here decides who runs next.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { HOME, paths, isEnv } from './config.mjs';
import { underLock, commit } from './lock.mjs';
import { rulesAbove } from './trust.mjs';
import { projectKey } from './files.mjs';
import { identity, isMine, tag } from './proc.mjs';
import { bold, dim, amber, wrap } from './style.mjs';
import { clock, die, dur, now, say, fakeFull } from './util.mjs';
import { readJSON } from './durable.mjs';

const FILE = path.join(HOME, 'envs.json');
const LOCK = path.join(HOME, 'envs.lock');
// Writes take milliseconds: a live holder past this is stuck on something else.
const LOCK_WAIT = 15e3;
// What each environment keeps: enough to see the last few days of a busy staging.
const KEEP = 50;
const SHOWN = 10;
// A note left after the lease ended fills in that lease's entry, when it's the same
// agent's and this recent: "dibs run env:staging -- ./deploy.sh" then "dibs env staging left ...".
const AMEND_FOR = 30 * 6e4;
// A note left during a lease waits for the lease's end. One whose lease ended
// without this file hearing of it (a disk that was full then) is dropped after this.
const PENDING_FOR = 24 * 36e5;
const GIT_WAIT = 2000;
// The person said no: refused, nothing ran (DIBS_CODES in src/commands.mjs).
const REFUSED = 78;

export { isEnv };
// staging -> env:staging; env:staging and account:asc stay as they are.
export const envName = n => (String(n).includes(':') ? String(n) : `env:${n}`);
export const projectOf = (cwd = process.cwd()) => process.env.DIBS_REPO || projectKey(cwd);
// A project's key is its origin URL or its folder: the last part of either names it.
// An origin URL can carry a token (https://user:token@host/...): never shown.
const shownRepo = repo => String(repo || '').replace(/\/\/[^/@]*@/, '//');
export const projectName = repo => String(repo || '').replace(/\.git$/, '').split(/[/:\\]/).filter(Boolean).pop() || String(repo || '');

function load() {
  let s = {};
  try { s = readJSON(FILE); } catch (e) {
    if (e.code !== 'ENOENT') say(`${FILE} was unreadable (${e.message}); starting with no environment history.`);
  }
  s.envs ||= [];
  return s;
}

// null when the lock stayed held past LOCK_WAIT.
const tryLocked = fn => underLock(LOCK, h => {
  const s = load();
  const before = JSON.stringify(s);
  const out = fn(s);
  if (JSON.stringify(s) !== before) commit(h, FILE, JSON.stringify(s, null, 1), { fake: () => fakeFull('state') });
  return out;
}, { wait: LOCK_WAIT, files: [FILE] });
function locked(fn) {
  const r = tryLocked(fn);
  if (!r) die(`${LOCK} is held by a dibs that's still running, and stayed held for ${LOCK_WAIT / 1000}s. Nothing was changed: run the same command again.`, 75);
  return r.out;
}

const find = (s, res, repo) => s.envs.find(e => e.res === res && e.repo === repo);
const findOrMake = (s, res, repo) => find(s, res, repo) || (s.envs.push({ res, repo, log: [], pending: {} }), s.envs[s.envs.length - 1]);

// What config.json and the project's .dibs.json files say about its environments,
// nearest file last so it wins. Read raw: this also runs after the state lock, where
// dying on a bad file would help nobody. A file that can't be read says nothing.
export function declared(cwd = process.cwd()) {
  const out = {};
  const add = envs => {
    if (!envs || typeof envs !== 'object' || Array.isArray(envs)) return;
    for (const [k, v] of Object.entries(envs)) {
      const res = envName(k);
      if (!isEnv(res)) continue;
      const c = v && typeof v === 'object' ? v : {};
      out[res] = { ...out[res], ...(typeof c.about === 'string' && { about: c.about }),
        ...(c.oneWay != null && { oneWay: c.oneWay === false ? null : typeof c.oneWay === 'string' && c.oneWay.trim() ? c.oneWay.trim() : true }) };
    }
  };
  try { add(JSON.parse(fs.readFileSync(paths.config, 'utf8')).envs); } catch {}
  for (const f of rulesAbove(cwd).reverse()) try { add(JSON.parse(fs.readFileSync(f, 'utf8')).envs); } catch {}
  return out;
}

// The commit a lease starts from, when its folder is in git: "main@1a2b3c4".
export function gitHead(cwd) {
  try {
    // One git call: the short sha, then the refs at HEAD ("HEAD -> main, origin/main"; just "HEAD" when detached).
    const [sha, refs = ''] = execFileSync('git', ['log', '-1', '--format=%h%n%D'], { cwd, encoding: 'utf8', timeout: GIT_WAIT, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n');
    const branch = refs.match(/HEAD -> ([^,]+)/)?.[1];
    return sha ? (branch ? `${branch}@${sha}` : sha) : null;
  } catch { return null; }
}

// ---- Lease ends, seen in withState ----------------------------------------

let ended = [];

// Called by withState with the leases a change removed. Copies what the record needs;
// written by recordEnds once the state lock is let go.
export function noteEnds(gone) {
  for (const l of gone) {
    const res = l.res.filter(isEnv);
    if (!res.length) continue;
    ended.push({ res, repo: l.repo || l.cwd || null, at: now(), lease: l.id, kind: l.kind, start: l.start, who: l.who, agent: l.agent || null, label: l.label || '',
      cmd: l.cmd || '', purpose: l.purpose || '', code: l.code ?? null, head: l.head || null, cwd: l.cwd || null,
      how: l.requeue ? 'requeued' : l.kind === 'run' ? (l.code == null ? 'lost' : 'exit') : l.expires && l.expires <= now() ? 'expired' : 'released' });
  }
}

// After the state lock: write down every end noteEnds saw. A change that wasn't written ended nothing.
export function recordEnds(written) {
  const xs = ended.splice(0);
  if (!written || !xs.length) return;
  const settings = new Map(xs.map(x => [x.cwd, x.cwd ? declared(x.cwd) : {}]));
  // Never dies: this runs as a job ends, whose exit code must come back whatever happens here.
  try {
    const r = tryLocked(s => {
      for (const x of xs) for (const res of x.res) {
        if (!x.repo) continue;
        const e = findOrMake(s, res, x.repo);
        const conf = settings.get(x.cwd)?.[res];
        if (conf) Object.assign(e, { about: conf.about ?? null, oneWay: conf.oneWay ?? null });
        const note = e.pending?.[x.lease];
        if (note) delete e.pending[x.lease];
        // A hold whose runs were each written down already says nothing new, unless its holder left a note.
        if (x.kind === 'hold' && !note && e.log.some(y => y.kind === 'run' && y.at >= x.start && y.who === x.who)) continue;
        const { res: _r, repo: _p, cwd: _c, ...entry } = x;
        e.log.push({ ...entry, what: note?.what ?? null });
        e.log = e.log.slice(-KEEP);
      }
    });
    if (!r) throw new Error(`${LOCK} stayed held for ${LOCK_WAIT / 1000}s`);
  } catch (e) {
    say(`couldn't write down what was left on ${xs.flatMap(x => x.res).join(', ')} (${e.message}). Leave a note by hand: dibs env <name> left "..."`);
  }
}

// ---- Reading --------------------------------------------------------------

// What an entry says was left there, in a few words.
export function whatLeft(x) {
  if (x.what) return x.what;
  if (x.kind === 'note') return '';
  if (x.kind === 'hold') return `held it ${dur(x.at - x.start)}, no note`;
  const cmd = x.cmd.length > 60 ? `${x.cmd.slice(0, 57)}...` : x.cmd;
  if (x.how === 'lost') return `ran ${cmd}; dibs lost it before it exited, so it may have stopped half way`;
  if (x.how === 'requeued') return `ran ${cmd}; stopped by dibs half way and put back in line`;
  return `ran ${cmd}, exit ${x.code}`;
}
const byWhom = x => tag({ who: x.who, label: x.label });
// One line about an entry: what, who, how long ago, and the facts beside it.
export function entryLine(x, t = now()) {
  const facts = [x.what && x.kind === 'run' ? `${x.cmd ? `ran ${x.cmd.slice(0, 40)}, ` : ''}exit ${x.code ?? '?'}` : '', x.head ? `from ${x.head}` : ''].filter(Boolean);
  return `${whatLeft(x) ? `"${whatLeft(x)}"` : '(no note)'} by ${byWhom(x)}, ${dur(Math.max(0, t - x.at))} ago${facts.length ? ` (${facts.join(', ')})` : ''}`;
}

// Leases on res in this project now, from the state as it is (read without the lock).
function holders(st, res, repo) {
  return (st.leases || []).filter(l => l.res.includes(res) && (l.repo || l.cwd) === repo && !(l.covered || []).includes(res));
}

// Every environment of a project (or of every project, with repo null): the declared
// ones, the ones with a history, and the ones leased now.
export function envsJson({ repo = null, cwd = process.cwd(), st = null, t = now() } = {}) {
  const s = load();
  const leases = (st?.leases || []).filter(l => l.res.some(isEnv));
  const keys = new Map();
  const add = (res, r) => { if (r) keys.set(`${res}\n${r}`, { res, repo: r }); };
  for (const e of s.envs) if (!repo || e.repo === repo) add(e.res, e.repo);
  for (const l of leases) for (const res of l.res.filter(isEnv)) if (!repo || (l.repo || l.cwd) === repo) add(res, l.repo || l.cwd);
  const here = repo ? declared(cwd) : {};
  for (const res of Object.keys(here)) add(res, repo);
  return [...keys.values()].map(({ res, repo: r }) => {
    const e = find(s, res, r) || { log: [] };
    const conf = r === repo ? here[res] : null;
    const using = st ? holders(st, res, r).map(l => ({ id: l.id, who: l.who, label: l.label || '', kind: l.kind, since: l.start, purpose: l.purpose || '', cmd: l.cmd || '' })) : [];
    const last = e.log.at(-1) || null;
    return { res, name: res.replace(/^env:/, ''), repo: shownRepo(r), project: projectName(r), about: conf?.about ?? e.about ?? null, oneWay: conf ? conf.oneWay ?? null : e.oneWay ?? null,
      using, last: last && { ...last, left: whatLeft(last) }, log: e.log.slice(-SHOWN).reverse().map(x => ({ ...x, left: whatLeft(x) })), at: t };
  }).sort((a, b) => a.project.localeCompare(b.project) || a.res.localeCompare(b.res));
}

// What the next holder hears before its command starts: one or two lines per environment.
export function briefing(lease, t = now()) {
  const repo = lease.repo || lease.cwd;
  const res = lease.res.filter(isEnv);
  if (!res.length || !repo) return [];
  const s = load();
  return res.map(r => {
    const last = find(s, r, repo)?.log.at(-1);
    const n = r.replace(/^env:/, '');
    return `${r}${last ? ` has ${entryLine(last, t)}.` : ': nothing written down about it yet.'} When you're done, say what you left there: dibs env ${n} left "..."`;
  });
}

// ---- dibs env -------------------------------------------------------------

// dibs env [<name> [left "what"]] [--all] [--json]
export async function env(args) {
  const json = args.includes('--json'), all = args.includes('--all');
  const words = args.filter(a => a !== '--json' && a !== '--all');
  const bad = words.find(a => a.startsWith('-'));
  if (bad) die(`unknown flag ${bad}. dibs env [<name>] [--all] [--json], or dibs env <name> left "what's there now"`);
  if (words[1] === 'left') return left(envName(words[0]), words.slice(2).join(' ').trim());
  if (words.length > 1) die(`dibs env ${words[0]} shows it; to say what you left there: dibs env ${words[0]} left "deployed web@1a2b3c"`);
  const { peek } = await import('./state.mjs');
  const repo = all ? null : projectOf();
  const list = envsJson({ repo, st: peek() });
  if (words[0]) {
    const res = envName(words[0]);
    if (!isEnv(res)) die(`${words[0]} isn't an environment name: letters, digits, dots and dashes, like staging, env:prod or account:asc`);
    const mine = list.filter(e => e.res === res);
    if (json) return console.log(JSON.stringify({ envs: mine }, null, 1));
    if (!mine.length) die(`${res} has no history ${all ? 'in any project' : `in ${projectName(repo)}`} and isn't in its .dibs.json. Lease it to start one: dibs run ${res} -- <command>`, 1);
    return console.log(mine.map(e => detail(e)).join('\n\n'));
  }
  if (json) return console.log(JSON.stringify({ envs: list }, null, 1));
  if (!list.length) return console.log(`No environments ${all ? 'anywhere yet' : `in ${projectName(repo)} yet`}. Name them in .dibs.json, {"envs": {"staging": {}, "prod": {"oneWay": "deploys reach users"}}}, and lease one: dibs run env:staging -- ./deploy.sh`);
  const out = [];
  let project = null;
  for (const e of list) {
    if (e.project !== project) { project = e.project; out.push(bold(all ? `${project} (${e.repo})` : project)); }
    out.push(`  ${e.res.padEnd(16)} ${summary(e)}`);
  }
  out.push('', dim('History of one: dibs env <name>. Say what you left there: dibs env <name> left "..."'));
  console.log(out.join('\n'));
}

function usingLine(e, t) {
  return e.using.map(l => `${l.kind === 'hold' ? 'held' : 'in use'} by ${tag(l)} for ${dur(t - l.since)}${l.purpose ? ` ("${l.purpose}")` : l.cmd ? `: ${l.cmd.slice(0, 50)}` : ''}`).join('; ');
}
function summary(e, t = now()) {
  const parts = [e.using.length ? amber(usingLine(e, t)) : 'free', e.last ? `last: ${entryLine(e.last, t)}` : 'nothing written down yet'];
  if (e.oneWay) parts.push(amber("needs the person's yes"));
  return parts.join('. ');
}
function detail(e, t = now()) {
  const out = [bold(`${e.res} in ${e.project}`) + (e.about ? `  ${e.about}` : '')];
  if (e.oneWay) out.push(amber(wrap(`  Needs the person's yes before each lease: ${e.oneWay === true ? 'it is marked one-way' : e.oneWay}.`, '  ')));
  out.push(e.using.length ? amber(`  Now: ${usingLine(e, t)}`) : '  Now: free');
  if (!e.log.length) out.push('  Nothing written down yet.');
  else {
    out.push('  What was left there, newest first:');
    for (const x of e.log) out.push(wrap(`    ${clock(x.at)}  ${entryLine(x, t)}`, '      '));
  }
  out.push('', dim(`  Say what you left there: dibs env ${e.name} left "..."`));
  return out.join('\n');
}

// dibs env <name> left "what": the caller's own words on what's there now. During the
// caller's lease they wait for its end; just after it, they fill in its entry; otherwise
// they're a note of their own (the person resetting staging by hand, say).
function left(res, what) {
  if (!isEnv(res)) die(`${res} isn't an environment name: letters, digits, dots and dashes, like staging, env:prod or account:asc`);
  if (!what) die(`left what? dibs env ${res.replace(/^env:/, '')} left "deployed web@1a2b3c"`);
  const repo = projectOf();
  const id = identity();
  // Inside dibs run, DIBS_LEASE names the run's own lease; else the caller's own lease on it.
  let st = {};
  try { st = JSON.parse(fs.readFileSync(paths.state, 'utf8')); } catch {}
  const leases = holders(st, res, repo).concat((st.leases || []).filter(l => l.res.includes(res) && (l.repo || l.cwd) === repo && (l.covered || []).includes(res)));
  const lease = leases.find(l => String(l.id) === process.env.DIBS_LEASE) || leases.find(l => isMine(l, id));
  const t = now();
  const r = locked(s => {
    const e = findOrMake(s, res, repo);
    for (const [k, p] of Object.entries(e.pending || {})) if (t - p.at > PENDING_FOR) delete e.pending[k];
    if (lease) { (e.pending ||= {})[lease.id] = { what, at: t }; return 'pending'; }
    const last = e.log.at(-1);
    if (last && last.kind !== 'note' && !last.what && last.who === id.who && t - last.at < AMEND_FOR) { last.what = what; return 'amended'; }
    e.log.push({ kind: 'note', at: t, start: t, who: id.who, agent: id.agent, label: id.label || '', what });
    e.log = e.log.slice(-KEEP);
    return 'noted';
  });
  const n = res.replace(/^env:/, '');
  if (r === 'pending') console.log(`Noted: ${res} will read "${what}" once your #${lease.id} ends. Leave another note before then to change it.`);
  else if (r === 'amended') console.log(`Noted: your last turn on ${res} now reads "${what}". The next agent to lease it hears so first.`);
  else console.log(`Noted on ${res}: "${what}". The next agent to lease it hears so first. Its history: dibs env ${n}`);
}

// ---- The door: leasing a one-way environment needs the person's yes -------

// Standing rules (the rules branch, src/rules.mjs) hook in here: a rule the person set
// for this kind of question ("env-prod") answers it, and nobody is asked. Returns the
// answer, or null to ask the person. Nothing answers until rules land.
export const ruleAnswer = (kind, ask) => null;

// Before a run or hold joins the line: every one-way environment it leases needs a yes.
// A lease covered by the caller's own hold on it already had one. Dies when the answer
// isn't yes (exit 78), or none came from the person (exit 75, as an unanswered question's wait does).
export async function door(o, cfg) {
  const res = [...new Set(o.res)].filter(isEnv);
  if (!res.length) return;
  const conf = declared();
  // A project that names its environments has only those: env:stagin would be a lease of its own, beside the real one.
  const known = Object.keys(conf);
  const stray = known.length && res.find(r => !conf[r]);
  if (stray) die(`${stray} isn't one of this project's environments (${known.sort().join(', ')}, named in .dibs.json or config.json "envs"). Did you mean ${closest(stray, known)}? Nothing ran.`);
  const doors = res.filter(r => conf[r]?.oneWay);
  if (!doors.length) return;
  const repo = projectOf();
  const id = identity(o);
  let st = {};
  try { st = JSON.parse(fs.readFileSync(paths.state, 'utf8')); } catch {}
  const held = r => (st.leases || []).some(l => l.kind === 'hold' && l.res.includes(r) && (l.repo || l.cwd) === repo && isMine(l, id));
  for (const r of doors.filter(r => !held(r))) {
    if (!o.purpose) die(`${r} needs the person's yes before anyone uses it, and they decide on your reason: add -m "why", like -m "ship the fixed checkout". Nothing ran.`);
    const n = r.replace(/^env:/, '');
    const what = o.cmd?.length ? `run ${o.cmd.join(' ').slice(0, 120)}` : `hold it${o.for ? ` for ${dur(o.for)}` : ''}`;
    const text = `May ${id.agent || id.who} use ${r} of ${projectName(repo)} now, to ${what}?`;
    const kind = r.replace(':', '-');
    const ruled = ruleAnswer(kind, { res: r, repo, text, purpose: o.purpose, who: id.who });
    const cantUndo = conf[r].oneWay === true ? `what's done on ${r} can't be taken back` : `${conf[r].oneWay} (${r} is marked one-way)`;
    const { answer, by } = ruled != null ? { answer: ruled, by: 'a standing rule' } : await ask(text, o, cantUndo, cfg);
    // Another agent's answer isn't the person's yes: on a one-way door it counts for nothing.
    if (by && ruled == null) die(`question about ${r} was answered by ${by} not the person, and ${r} needs the person's own yes. Nothing ran and nothing joined the line (exit 75). Run the same command again to ask the person.`, 75);
    const who = by || 'the person';
    if (String(answer).trim().toLowerCase() !== 'yes')
      die(`${who} answered "${answer}" to using ${r}, so nothing ran and nothing joined the line. Don't run it again unless they say otherwise (exit ${REFUSED}: refused, nothing ran); see what's there: dibs env ${n}`, REFUSED);
    say(`${who} said yes to ${r}; joining the line for it.`);
  }
}

// The declared name fewest edits away from r.
function closest(r, names) {
  const edits = (a, b) => {
    let row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      row = next;
    }
    return row[b.length];
  };
  return names.reduce((best, n) => (edits(r, n) < edits(r, best) ? n : best));
}

// dibs question --one-way --wait, with its answer kept off stdout, which is the command's.
async function ask(text, o, cantUndo, cfg) {
  const { question, asked } = await import('./questions.mjs');
  const args = [text, '--options', 'yes,no', '--recommend', 'yes', '-m', o.purpose, '--one-way', cantUndo, '--wait',
    ...(o.as ? ['--as', o.as] : []), ...(o.prio ? ['-p', o.prio] : []), ...(o.maxWait != null && o.maxWait !== Infinity ? ['--timeout', `${Math.max(1, Math.round(o.maxWait / 1000))}s`] : [])];
  const log = console.log;
  let answer = null;
  console.log = x => { answer = String(x); };
  // Only the person's own yes, asked each time: no past decision or standing rule stands in for it.
  try { await question(args, cfg, { personOnly: true }); } finally { console.log = log; }
  // An agent may answer for the person (on the record, as its name): say so, never "the person".
  const q = asked().filter(x => x.text === text && x.answer === answer).at(-1);
  return { answer, by: q?.answeredBy ? `${q.answeredBy}, an agent,` : null };
}
