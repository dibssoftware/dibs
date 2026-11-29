// dibs review: one agent asks another to look over a change before it lands, so the person isn't
// the only check. The author names a branch or a commit range in a repo and what to look at; dibs
// picks a reviewer among the agents running now (never the author's own session): one that knows
// the area first (dibs who knows, src/route.mjs, when this dibs has it), then one working in the
// same repo, then one listening, so it hears the request within seconds. The request reaches it as
// any message from another agent does, signed by the author, never as the person's. The reviewer
// answers with approve or changes and notes; the author hears the answer the same way.
//
// An approval covers the commit it was asked about. A project whose .dibs.json says
// "reviewBeforeMerge" gets the guard hook's check (src/reviewgate.mjs): a merge into main, or a push to it, of a
// commit nobody approved is turned away with the command that asks for a review.
//
// Reviews keep their own file and lock (reviews.json), like handoffs: nothing here decides who
// runs next. The hook reads the file without the lock; writes are renames.
import path from 'node:path';
import fs from 'node:fs';
import { HOME } from './config.mjs';
import { logChange } from './owner.mjs';
import { makeAlive, sessionFiles } from './proc.mjs';
import { whoAmI, send, messageTo, othersNow, delivery, unreachable } from './talk.mjs';
import { cwdOf } from './about.mjs';
import { underLock, commit } from './lock.mjs';
import { REVIEWS as FILE, git, guarded, standing, DEFAULT_INTO } from './reviewgate.mjs';
import { expand } from './files.mjs';
import { minutes } from './plain.mjs';
import { bold, dim, columns } from './style.mjs';
import { die, now, say, fakeFull } from './util.mjs';
import { readJSON } from './durable.mjs';

const LOCK = path.join(HOME, 'reviews.lock');
// Writes take milliseconds: a live holder past this is stuck on something else, and the caller hears so.
const LOCK_WAIT = 15e3;
// An open request nobody answered in a week is stale.
const OPEN_FOR = 7 * 864e5;
// Two weeks of answers: an approval has to outlast the wait for a merge, and the list stays short.
const KEEP_FOR = 14 * 864e5;
const KEEP_DONE = 300;
// What to look at is a few sentences, as a message is.
const MAX_NOTE = 4000;
// The changed files kept with a request, for the list and for picking who knows them.
const FILES_KEPT = 100;
// The list shows this many of the most recently answered.
const RECENT = 5;
// The board and the page show answers this recent beside the open requests.
const SHOWN_FOR = 864e5;
// A commit as a request names it: long enough to stay unique in any repo an agent works in.
const SHA_SHOWN = 12;

const USAGE = `dibs review request [<branch>|<from>..<to>] [-m "what to look at"] [--to <agent>] [--repo <dir>] [--pr <n>]
                                       ask another agent to review a change (no branch: the one checked out, against main);
                                       dibs picks one that knows the area and is running, and you hear its answer
dibs review approve <id> ["notes"]     it's good to merge; its author hears your notes
dibs review changes <id> "what to change"   not yet; its author hears what to change
dibs review cancel <id>                drop a request
dibs review list [--all] [--json]      open requests and recent answers (--all: every answer kept)
dibs review check [<branch>] [--repo <dir>]   exit 0 if that commit has an approving review, 1 if not`;

const OPEN = 'open', APPROVED = 'approved', CHANGES = 'changes';

function locked(fn) {
  let lost = [];
  const r = underLock(LOCK, h => {
    const s = load();
    const before = JSON.stringify(s);
    lost = reap(s);
    const out = fn(s);
    if (JSON.stringify(s) !== before) commit(h, FILE, JSON.stringify(s, null, 1), { fake: () => fakeFull('state') });
    return out;
  }, { wait: LOCK_WAIT, files: [FILE] });
  if (!r) die(`${LOCK} is held by a dibs that's still running, and stayed held for ${LOCK_WAIT / 1000}s. Nothing was changed: run the same command again.`, 75);
  // Told after the lock: a message takes the messages lock.
  for (const x of lost) if (x.from) tryTell(x.from, `${x.gone} was reviewing ${x.id} (${what(x)}), and its session ended before it answered. `
    + `Ask again and dibs picks someone else: dibs review request ${x.ref}${x.pr != null ? ` --pr ${x.pr}` : ''}`);
  return r.out;
}

function load() {
  let s = {};
  try { s = readJSON(FILE); } catch (e) {
    if (e.code !== 'ENOENT') say(`${FILE} was unreadable (${e.message}); starting with no reviews.`);
  }
  s.seq ||= 0; s.reviews ||= [];
  return s;
}

// An open request whose reviewer's Claude Code session is gone has no reviewer any more, and its
// author is told. Open ones expire after OPEN_FOR; answered ones stay KEEP_FOR. Returns the ones it
// took a reviewer from.
function reap(s, t = now()) {
  const waiting = s.reviews.filter(x => x.state === OPEN && x.reviewer?.session && x.reviewer.agentId === 'main');
  const lost = [];
  if (waiting.length) {
    const files = sessionFiles();
    const up = makeAlive(files.map(f => f.pid));
    const live = new Set(files.filter(f => up(f.pid)).map(f => f.sessionId));
    for (const x of waiting) {
      if (live.has(x.reviewer.session)) continue;
      lost.push({ ...x, gone: x.reviewer.name });
      (x.history ||= []).push({ state: 'unassigned', by: x.reviewer.name, why: 'its session ended', at: t });
      x.reviewer = null;
    }
  }
  for (const x of s.reviews) if (x.state === OPEN && t - x.at > OPEN_FOR) Object.assign(x, { state: 'expired', answeredAt: t });
  const closed = s.reviews.filter(x => x.state !== OPEN && t - (x.answeredAt || x.at) < KEEP_FOR).slice(-KEEP_DONE);
  s.reviews = s.reviews.filter(x => x.state === OPEN || closed.includes(x));
  return lost;
}

const short = sha => String(sha || '').slice(0, SHA_SHOWN);
const what = x => (x.branch ? `${x.branch} at ${short(x.head).slice(0, 7)}` : `${short(x.base).slice(0, 7)}..${short(x.head).slice(0, 7)}`);
const word = s => (/^[\w.,/@:=+~^-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`);
const nameOf = me => me?.name || 'the person';
function tryTell(to, text) { try { messageTo(to, text); } catch {} }
const sameAgent = (a, b) => !!a?.session && a.session === b?.session;

const idOf = arg => {
  const n = Number(String(arg ?? '').replace(/^r/i, ''));
  return arg && Number.isInteger(n) && n > 0 ? n : die('which review? Its id is the r number: dibs review approve r3 "looks right". Open ones: dibs review list');
};
const rid = x => `r${x.id}`;
const refuse = (err, code = 1) => ({ err, code });
const said = r => (r.err ? die(r.err, r.code) : r);

export async function review(args) {
  const sub = args[0];
  if (sub === 'request' || sub === 'ask') return request(args.slice(1));
  if (sub === 'approve') return answer(args, APPROVED);
  if (sub === 'changes') return answer(args, CHANGES);
  if (sub === 'cancel') return cancel(args);
  if (sub === 'check') return check(args.slice(1));
  if (sub === 'help' || sub === '-h' || sub === '--help') return console.log(USAGE);
  if (!sub || sub === 'list' || sub.startsWith('--')) return list(args.filter(a => a !== 'list'));
  die(`unknown dibs review ${sub}.\n${USAGE}`);
}

function flags(args, takes) {
  const o = { words: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], next = () => args[++i] ?? die(`${a} needs a value.\n${USAGE}`);
    if (a === '-m' || a === '--msg') { if (!takes.includes('m')) die(`unknown flag ${a}.\n${USAGE}`); o.note = next().trim(); }
    else if (a === '--to' && takes.includes('to')) o.to = next();
    else if (a === '--repo') o.repo = path.resolve(expand(next()));
    else if (a === '--pr' && takes.includes('pr')) { const n = Number(String(next()).replace(/^#/, '')); o.pr = Number.isInteger(n) && n > 0 ? n : die('--pr takes the pull request\'s number: --pr 42'); }
    else if (a === '--json') o.json = true;
    else if (a === '--all' && takes.includes('all')) o.all = true;
    else if (a.startsWith('-') && a.length > 1 && !a.includes('..')) die(`unknown flag ${a}.\n${USAGE}`);
    else o.words.push(a);
  }
  return o;
}

// What a request names, read from git in dir: { repo (the git common dir, the same for every
// worktree), root, branch, base, head, ref, files, stat }. Dies saying why when it can't.
function resolve(dir, ref) {
  const top = git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel']);
  if (!top) die(`${dir} isn't in a git repo. Run this in the repo, or say which: --repo <dir>`);
  const [repo, root] = top.split('\n');
  const sha = r => (/^[\w./@{}~^-]{1,200}$/.test(r) ? git(dir, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`]) : null)
    || die(`no commit ${r} in ${root}. Name a branch, a commit or a range: dibs review request fix-login, or main..fix-login`);
  const isBranch = r => !!git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${r}`]);
  let base, head, branch, into = null;
  if (ref && ref.includes('..')) {
    const three = ref.includes('...');
    const [a, b = ''] = ref.split(three ? '...' : '..');
    head = sha(b || 'HEAD');
    base = three ? git(dir, ['merge-base', sha(a || 'HEAD'), head]) : sha(a || 'HEAD');
    branch = b && isBranch(b) ? b : null;
  } else {
    if (!ref) ref = git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']) || 'HEAD';
    head = sha(ref);
    branch = isBranch(ref) ? ref : null;
    into = (guarded(root) || DEFAULT_INTO).find(isBranch) || null;
    if (!into) die(`there's no main or master here to compare ${ref} with. Name what to review as a range: dibs review request <from>..${word(ref)}`);
    base = git(dir, ['merge-base', into, head]);
    if (base === head) die(`${ref} has nothing ${into} doesn't, so there's nothing to review against it. Name a range instead: dibs review request ${into}~3..${into}`);
  }
  if (!base) die(`${ref} and its base share no history, so there's no change to review. Name a range: dibs review request <from>..<to>`);
  const files = (git(dir, ['diff', '--name-only', base, head]) || '').split('\n').filter(Boolean);
  if (!files.length) die(`${ref || 'that'} changes no files against ${short(base).slice(0, 7)}, so there's nothing to review.`);
  const stat = (git(dir, ['diff', '--shortstat', base, head]) || '').trim();
  return { repo, root, branch, base, head, ref: ref || (branch ?? `${short(base)}..${short(head)}`), files, stat, into };
}

// The folder the changed files share, as an absolute path: what "who knows" is asked about.
function area(info) {
  const dirs = info.files.map(f => path.dirname(f).split('/'));
  let common = dirs[0] || [];
  for (const d of dirs) { let k = 0; while (k < common.length && d[k] === common[k]) k++; common = common.slice(0, k); }
  return path.join(info.root, ...common.filter(x => x && x !== '.'));
}

// Who should review: an agent running now that isn't the author, best first. skip: names that
// already had it. Returns { name, why } or null when nobody can.
async function pick(info, args, skip = new Set()) {
  const others = othersNow('review', args).filter(a => a.name && !skip.has(a.name) && (a.reach === 'listening' || a.reach === 'working'));
  if (!others.length) return null;
  // dibs who knows, when this dibs has it: the agents that edited, held, ran or posted about the area.
  let routed = [];
  try { routed = (await import('./route.mjs')).lookup(area(info), { cwd: info.root }).found || []; } catch {}
  const routeAt = new Map(routed.map((m, i) => [m.name, i]));
  const repos = new Map();
  const sameRepo = a => {
    const cwd = a.session && cwdOf(a.session);
    if (!cwd) return false;
    if (!repos.has(cwd)) repos.set(cwd, git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
    return repos.get(cwd) === info.repo;
  };
  const key = a => [routeAt.get(a.name) ?? Infinity, sameRepo(a) ? 0 : 1, a.reach === 'listening' ? 0 : 1, a.agentId === 'main' ? 0 : 1];
  const ranked = others.map(a => ({ a, k: key(a) })).sort((x, y) => { for (let i = 0; i < x.k.length; i++) if (x.k[i] !== y.k[i]) return x.k[i] - y.k[i]; return 0; });
  const { a, k } = ranked[0];
  const r = routed[k[0]];
  const why = [Number.isFinite(k[0]) ? `knows ${path.relative(info.root, area(info)) || 'this repo'}${r?.why?.[0]?.text ? ` (${r.why[0].text})` : ''}` : '',
    k[1] === 0 ? 'works in the same repo' : '', a.reach === 'listening' ? 'is listening' : 'is working now'].filter(Boolean).join(', ');
  return { name: a.name, why };
}

async function request(args) {
  const o = flags(args, ['m', 'to', 'pr']);
  if (o.words.length > 1) die(`review one branch or range at a time: dibs review request fix-login -m "what to look at"\n${USAGE}`);
  if ((o.note || '').length > MAX_NOTE) die(`what to look at is ${o.note.length} characters; keep it under ${MAX_NOTE}, or point to a file. Nothing was asked.`);
  const info = resolve(o.repo || process.cwd(), o.words[0]);
  const me = whoAmI('review', args);
  if (o.to) {
    const no = unreachable(o.to);
    if (no) die(no, 1);
    if (me && o.to === me.name) die("that's you. Another agent has to review it: leave out --to and dibs picks one.");
  }
  // Asked again for the same commit: the same request, to someone new when there's anyone (the last one never answered).
  const was = locked(s => { const x = s.reviews.find(r => r.state === OPEN && r.repo === info.repo && r.head === info.head); return x ? { ...x } : null; });
  const skip = new Set(was?.reviewer ? [was.reviewer.name] : []);
  // With nobody else about, the one that had it hears it again, as a reminder.
  const chosen = o.to ? { name: o.to, why: 'was named by the author' } : (await pick(info, args, skip)) || (skip.size ? await pick(info, args) : null);
  const x = locked(s => {
    let x = s.reviews.find(r => r.state === OPEN && r.repo === info.repo && r.head === info.head);
    if (!x) {
      x = { id: ++s.seq, repo: info.repo, root: info.root, branch: info.branch, base: info.base, head: info.head, ref: info.ref,
        files: info.files.slice(0, FILES_KEPT), changed: info.files.length, stat: info.stat, from: me, state: OPEN, at: now(), history: [] };
      s.reviews.push(x);
    }
    if (o.note) x.note = o.note;
    if (o.pr != null) x.pr = o.pr;
    x.reviewer = chosen ? { name: chosen.name } : null;
    x.picked = chosen?.why || null;
    x.history.push({ state: 'asked', by: nameOf(me), ...(chosen && { of: chosen.name }), at: now() });
    return { ...x };
  });
  logChange('review request', { id: rid(x), ...(chosen && { to: chosen.name }) });
  if (!chosen) {
    if (o.json) return console.log(JSON.stringify({ review: shown(x), to: null }));
    return console.log(`${rid(x)} is asked for ${what(x)}, but no other agent is working or listening here now, so nobody has it yet. `
      + `It waits on the board; any agent can answer it (dibs review approve ${rid(x)} "notes"), and asking again later picks one: dibs review request ${word(x.ref)}`);
  }
  const files = `${x.changed} file${x.changed === 1 ? '' : 's'}${x.stat ? `, ${x.stat.replace(/^\d+ files? changed,?\s*/, '')}` : ''}`;
  const text = `Review request ${rid(x)}: ${nameOf(me)} asks you to review ${what(x)} in ${x.root} (${files}).`
    + `${x.note ? ` What to look at: ${x.note}` : ''}${x.pr != null ? ` It's pull request #${x.pr}.` : ''}`
    + `\nSee it: git -C ${word(x.root)} diff ${short(x.base)}..${short(x.head)}`
    + `\nAnswer: dibs review approve ${rid(x)} "what you checked", or dibs review changes ${rid(x)} "what to change". ${me ? `${me.name} hears` : 'The person sees'} your answer.`
    + ` dibs picked you for this (${chosen.why}). If you can't review it, say so: ${me ? `dibs say --to ${word(me.name)} "..."` : 'dibs say "..."'}`;
  const r = send(chosen.name, text, 'review', args);
  // The record keeps how to reach the reviewer, for its session's end and the cancel notice.
  locked(s => { const y = s.reviews.find(z => z.id === x.id); if (y?.reviewer?.name === chosen.name) Object.assign(y.reviewer, { session: r.th.session, agentId: r.th.agentId, who: r.th.who }); });
  if (o.json) return console.log(JSON.stringify({ review: shown(x), to: r.to }));
  const d = delivery(r);
  console.log(`${rid(x)} (${what(x)}) is with ${r.to}, who ${chosen.why}${d.startsWith('but ') ? ', ' : ': '}${d}`
    + ` Its answer reaches you like any message. Where it stands: dibs review list`);
}

// approve and changes: anyone but the author's own session may answer, the person included, and
// the author hears who did.
async function answer(args, verdict) {
  const me = whoAmI('review', args);
  const name = nameOf(me);
  const n = idOf(args[1]);
  const note = args.slice(2).join(' ').trim().slice(0, MAX_NOTE);
  if (verdict === CHANGES && !note) die(`say what to change: dibs review changes r${n} "the retry loop never gives up". Nothing was answered.`);
  const x = said(locked(s => {
    const x = s.reviews.find(r => r.id === n);
    if (!x) return refuse(`no review r${n}. Open ones: dibs review list`);
    if (x.state === 'cancelled' || x.state === 'expired') return refuse(`${rid(x)} is ${x.state}. Its author can ask again: dibs review request ${word(x.ref)}`);
    if (sameAgent(me, x.from)) return refuse(`you asked for ${rid(x)}, so another agent has to answer it. It's with ${x.reviewer?.name || 'nobody yet'}: dibs review list`);
    Object.assign(x, { state: verdict, answeredAt: now(), verdictBy: name, verdictNote: note || null });
    x.history.push({ state: verdict, by: name, ...(note && { note }), at: now() });
    return { ...x };
  }));
  logChange(verdict === APPROVED ? 'review approve' : 'review changes', { id: rid(x) });
  // The branch may have moved on since the request: the answer covers the commit that was asked about.
  const tip = x.branch ? git(x.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${x.branch}`]) : null;
  const moved = tip && tip !== x.head ? ` ${x.branch} has moved to ${short(tip).slice(0, 7)} since, so this answer covers ${short(x.head).slice(0, 7)} only.` : '';
  if (x.from && !sameAgent(me, x.from)) {
    tryTell(x.from, verdict === APPROVED
      ? `${name} approved ${rid(x)} (${what(x)})${note ? `: ${note}${/[.!?]$/.test(note) ? '' : '.'}` : '.'}${moved} Merge when you're ready.`
      : `${name} asked for changes in ${rid(x)} (${what(x)}): ${note}\nMake them, commit, and ask again: dibs review request ${word(x.ref)}${x.pr != null ? ` --pr ${x.pr}` : ''}`);
  }
  console.log(`${rid(x)} ${verdict === APPROVED ? 'approved' : 'needs changes'}.${x.from ? ` ${x.from.name} is told.` : ''}${moved}`);
}

function cancel(args) {
  const me = whoAmI('review', args);
  const n = idOf(args[1]);
  const x = said(locked(s => {
    const x = s.reviews.find(r => r.id === n);
    if (!x) return refuse(`no review r${n}. Open ones: dibs review list`);
    if (x.state !== OPEN) return refuse(`${rid(x)} is already ${x.state}.`);
    Object.assign(x, { state: 'cancelled', answeredAt: now(), verdictBy: nameOf(me) });
    x.history.push({ state: 'cancelled', by: nameOf(me), at: now() });
    return { ...x };
  }));
  logChange('review cancel', { id: rid(x) });
  if (x.reviewer?.session && !sameAgent(me, x.reviewer)) tryTell(x.reviewer, `${rid(x)} (${what(x)}) was cancelled by ${nameOf(me)}: no need to review it.`);
  console.log(`${rid(x)} is cancelled.`);
}

// dibs review check [<branch>] [--repo dir]: what the guard hook would find, for scripts and agents.
function check(args) {
  const o = flags(args, []);
  const dir = o.repo || process.cwd();
  const top = git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!top) die(`${dir} isn't in a git repo. Run this in the repo, or say which: --repo <dir>`);
  const ref = o.words[0] || 'HEAD';
  const sha = /^[\w./@{}~^-]{1,200}$/.test(ref) ? git(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) : null;
  if (!sha) die(`no commit ${ref} here.`);
  const s = standing(load().reviews, { repo: top, sha, branch: ref === 'HEAD' ? null : ref });
  const into = guarded(dir);
  const rule = into ? `This repo asks for one before merging into ${into.join(' or ')}.` : 'This repo doesn\'t ask for one before merging.';
  if (o.json) { console.log(JSON.stringify({ sha, approved: s.approved ? shown(s.approved) : null, open: s.open ? shown(s.open) : null, required: into })); process.exitCode = s.approved ? 0 : 1; return; }
  if (s.approved) return console.log(`${short(sha).slice(0, 7)} is approved: ${rid(s.approved)} by ${s.approved.verdictBy}${s.approved.verdictNote ? ` ("${s.approved.verdictNote}")` : ''}. ${rule}`);
  const why = s.open ? `${rid(s.open)} is waiting on ${s.open.reviewer?.name || 'any agent'}` : s.changes ? `${s.changes.verdictBy} asked for changes in ${rid(s.changes)}`
    : s.older ? `${rid(s.older)} approved ${short(s.older.head).slice(0, 7)}, before it moved` : 'nobody has been asked';
  die(`${short(sha).slice(0, 7)} has no approving review: ${why}. ${rule} Ask: dibs review request${ref === 'HEAD' ? '' : ` ${word(ref)}`}`, 1);
}

// What the board, the page, the phone and --json show of one: names and commits, never sessions or paths.
export const shown = x => ({ id: rid(x), state: x.state, project: path.basename(x.root || ''), branch: x.branch || null, base: short(x.base), head: short(x.head),
  changed: x.changed ?? (x.files || []).length, stat: x.stat || null, note: x.note || null, pr: x.pr ?? null, from: x.from?.name || 'the person',
  reviewer: x.reviewer?.name || null, picked: x.picked || null, at: x.at, answeredAt: x.answeredAt || null, by: x.verdictBy || null, verdict: x.verdictNote || null });

// Open requests and the answers of the last day, newest first, for the board and the page. Read
// without the lock; the reaping isn't saved.
export function reviewsNow(t = now()) {
  if (!fs.existsSync(FILE)) return [];
  const s = load();
  reap(s, t);
  return s.reviews.filter(x => x.state === OPEN || ((x.state === APPROVED || x.state === CHANGES) && t - x.answeredAt < SHOWN_FOR))
    .sort((a, b) => (b.answeredAt || b.at) - (a.answeredAt || a.at)).map(shown);
}

// Answers given between since and t, for dibs recap.
export function answeredSince(since, t = now()) {
  if (!fs.existsSync(FILE)) return [];
  return load().reviews.filter(x => (x.state === APPROVED || x.state === CHANGES) && x.answeredAt > since && x.answeredAt <= t).map(shown);
}

// One line for the board.
export const reviewLine = (x, t = now()) => `${x.id} ${x.branch || `${x.base.slice(0, 7)}..${x.head.slice(0, 7)}`} in ${x.project} from ${x.from}, `
  + (x.state === OPEN ? (x.reviewer ? `with ${x.reviewer} ${t - x.at < 6e4 ? 'since just now' : `for ${minutes(t - x.at)}`}` : 'nobody has it yet')
    : x.state === APPROVED ? `approved by ${x.by}` : x.state === CHANGES ? `changes asked by ${x.by}` : x.state);

function list(args) {
  const o = flags(args, ['all']);
  const all = !!o.all;
  if (o.words.length) die(`unknown ${o.words[0]}.\n${USAGE}`);
  const t = now();
  const s = locked(x => x);
  const open = s.reviews.filter(x => x.state === OPEN).sort((a, b) => a.at - b.at);
  const done = s.reviews.filter(x => x.state !== OPEN).sort((a, b) => (b.answeredAt || 0) - (a.answeredAt || 0));
  if (o.json) return console.log(JSON.stringify({ reviews: [...open, ...(all ? done : done.slice(0, RECENT))].map(shown) }, null, 1));
  if (!open.length && !done.length) return console.log('No reviews. Ask another agent to look over a change: dibs review request <branch> -m "what to look at"');
  const out = [bold(open.length ? `${open.length} waiting for an answer:` : 'Nothing waiting for an answer.')];
  out.push(...columns(open.map(x => [rid(x), reviewLine(shown(x), t).replace(/^r\d+ /, '') + (x.note ? dim(` (${x.note.slice(0, 80)})`) : '')])));
  const old = all ? done : done.slice(0, RECENT);
  if (old.length) {
    out.push('', dim(all ? 'Answered:' : 'Answered lately:'));
    out.push(...columns(old.map(x => [rid(x), dim(`${reviewLine(shown(x), t).replace(/^r\d+ /, '')}${x.verdictNote ? `: ${x.verdictNote.slice(0, 120)}` : ''}`)])));
  }
  out.push('', dim('Answer one: dibs review approve <id> "notes", or dibs review changes <id> "what to change". Everything: dibs review help'));
  console.log(out.join('\n'));
}
