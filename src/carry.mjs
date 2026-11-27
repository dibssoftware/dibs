// Work outlives the session. Agents stop all the time (a full context, a crash, a closed window),
// and their work stops with them. When dibs finds a Claude Code session gone with work still open
// (its last progress post wasn't --done, or it had taken a handoff or work item), it packs up what
// it knows: where the work is and what git says of it (uncommitted files, unpushed commits, read
// only), the open task and its last posts, what the trail saw it do (src/trail.mjs, once merged),
// questions it asked that nobody answered, the files it held leases on, its session's title and
// what it was asked. That becomes an open handoff (src/handoffs.mjs), from the agent that stopped:
//   - offered first to an agent listening (dibs listen) in the same project, the best fit first;
//   - else, or when that one doesn't take it, the person sees it on the page and the phone, and
//     gives it to an agent (dibs handoff give) or drops it (dibs handoff cancel).
// The taker hears it as dibs's own message (kind carry in src/talk.mjs), never as the person's.
//
// Nothing tells dibs a session ended: Claude Code fires no hook for a crash or a closed window. So
// it's found on a later look, by whoever looks (the throttle watcher every minute, the relay
// connector, the page, dibs listen, dibs handoff list): a session with no live process, whose
// transcript has been still for GRACE. A session that comes back takes its work back: an open
// carry of it is dropped.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { HOME } from './config.mjs';
import { sessionFiles, makeAlive } from './proc.mjs';
import { read as readPosts, tasks } from './progress.mjs';
import { lastSeen } from './about.mjs';
import { projectKey, gitRoot, isFiles, FILES } from './files.mjs';
import { locked, load, find, hid, OPEN, TAKEN } from './handoffs.mjs';
import { carryTo, listenersNow } from './talk.mjs';
import { asked } from './questions.mjs';
import { peek } from './state.mjs';
import { EVENTS } from './events.mjs';
import { minutes } from './plain.mjs';
import { now, clock } from './util.mjs';

// When dibs started watching (carry.json). Only work posted after that counts: the first look on
// a machine would otherwise turn every session that ended in the last day into a handoff at once.
const FILE = path.join(HOME, 'carry.json');
// A session whose last post is older than this ended long ago, and its task with it.
const WINDOW = 12 * 36e5;
// A session's transcript still this long before it's taken as ended: a resume starts a new
// process for the same session within seconds, and its transcript moves again.
const GRACE = process.env.DIBS_CARRY_GRACE ? Number(process.env.DIBS_CARRY_GRACE) : 2 * 6e4;
// The long-running lookers (the throttle watcher, the relay connector, dibs listen) look this often.
const SWEEP_EVERY = 30e3;
// A listener with a task posted this recently, not closed, is busy with its own work.
const BUSY_FOR = 3 * 36e5;
// Git gets this long per call; a repo on a sleeping network volume isn't worth waiting on.
const GIT_WAIT = 5000;
// The end of the event log that's read for the file leases a session held: about a day here.
const EVENTS_TAIL = 1024 * 1024;
// What the package lists at most of each thing, and its length: it's a message, and a handoff's
// context is at most 4000 characters (src/handoffs.mjs).
const POSTS_SHOWN = 4, FILES_SHOWN = 8, TRAIL_SHOWN = 5, QUESTIONS_SHOWN = 4;
const ASKED_SHOWN = 400;
const MAX_TEXT = 3800;

const cut = (s, n) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 3).trimEnd()}...` : x; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

let lastAt = 0, running = null;
// Look for sessions that ended with work open, and hand their work on. Returns the handoffs made.
// One look at a time per process; force skips the wait between looks.
export function sweep({ force = false, t = now() } = {}) {
  if (running) return running;
  if (!force && t - lastAt < SWEEP_EVERY) return Promise.resolve([]);
  lastAt = t;
  running = look(t).finally(() => { running = null; });
  return running;
}
// For the loops that can't wait on git: a look started, not waited for. A look that fails is
// tried again on the next one, and the work stays where it was meanwhile.
export const sweepSoon = () => { sweep().catch(() => {}); };

function watchingSince(t) {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')).since; } catch {}
  fs.mkdirSync(HOME, { recursive: true });
  const tmp = `${FILE}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ since: t }));
  fs.renameSync(tmp, FILE);
  return null;
}

async function look(t) {
  const files = sessionFiles();
  // No Claude Code session on record at all: dibs can't tell an ended session from one it can't see.
  if (!files.length) return [];
  const up = makeAlive(files.map(f => f.pid));
  const live = new Set(files.filter(f => up(f.pid)).map(f => f.sessionId));
  const since = watchingSince(t);
  if (since == null) return [];
  const st = load();
  if (st.handoffs.some(x => x.state === OPEN && x.carry && live.has(x.carry.session))) takeBack(live, t);
  const made = [];
  for (const c of candidates(st, live, since, t)) {
    const x = await handOn(c, files, t);
    if (x) made.push(x);
  }
  return made;
}

// A session that runs again takes its work back: an open handoff made of it is dropped, and an
// item it had taken loses the package and stays open, as it was.
function takeBack(live, t) {
  locked(s => {
    for (const x of s.handoffs) {
      if (x.state !== OPEN || !x.carry || !live.has(x.carry.session)) continue;
      if (x.from?.session === x.carry.session) Object.assign(x, { state: 'cancelled', closedAt: t, cancelledBy: `dibs: ${x.carry.who}'s session is running again` });
      else delete x.carry;
    }
  });
}

// Sessions gone, with work open: { session, posts, item, seen, quiet }.
function candidates(st, live, since, t) {
  const by = new Map();
  const add = session => { if (!by.has(session)) by.set(session, { session, posts: [], item: null }); return by.get(session); };
  for (const p of readPosts({ since: Math.max(since, t - WINDOW) })) if (p.session && !live.has(p.session)) add(p.session).posts.push(p);
  for (const [session, c] of by) {
    // Its last word (its lead's, when it has subagents) closed its work: it ended cleanly.
    const main = c.posts.filter(p => !p.agentId);
    if ((main.length ? main : c.posts).at(-1).state === 'done') by.delete(session);
  }
  // A handoff or work item it had taken: still marked taken, or opened again by an earlier read.
  for (const x of st.handoffs) {
    const gone = x.state === TAKEN ? x.taker?.session : x.state === OPEN && !x.carry ? x.returns?.at(-1)?.session : null;
    const at = x.state === TAKEN ? x.takenAt : x.returns?.at(-1)?.at;
    if (gone && !live.has(gone) && at >= since) add(gone).item = x;
  }
  const out = [];
  for (const c of by.values()) {
    c.seen = lastSeen(c.session);
    // No transcript here: not a Claude Code session on this machine, so nothing says it ended.
    if (!c.seen) continue;
    c.quiet = Math.max(c.seen.touched, c.posts.at(-1)?.at || 0);
    if (t - c.quiet < GRACE) continue;
    if (st.handoffs.some(x => x.carry?.session === c.session && x.carry.upTo >= c.quiet)) continue;
    out.push(c);
  }
  return out;
}

async function handOn(c, files, t) {
  const p = await pack(c, files, t);
  const offer = p.key ? bestListener(p, c.session, t) : null;
  const x = locked(s => {
    if (s.handoffs.some(y => y.carry?.session === c.session && y.carry.upTo >= c.quiet)) return null;
    const carry = { session: c.session, who: p.name, at: t, stoppedAt: c.quiet, upTo: c.quiet, project: p.project, branch: p.branch, cwd: p.cwd,
      git: p.git ? { changed: p.git.changed.length, unpushed: p.git.unpushed } : null, text: p.text,
      ...(offer && { offered: { name: offer.name, at: t } }) };
    // The item it had taken is what's handed on (the read that took this lock opened it again); else its task, as a new handoff.
    let x = c.item && find(s, c.item.id);
    // Still taken: its taker's process looked alive to this read. The next look settles it.
    if (x?.state === TAKEN) return null;
    if (x?.state === OPEN && !x.carry) Object.assign(x, { carry, to: null });
    else if (!c.posts.length) return null;
    else s.handoffs.push(x = { id: ++s.seq, title: p.title, context: p.text, from: { name: p.name, who: p.who, session: c.session, agentId: 'main' },
      to: null, state: OPEN, at: t, carry });
    return { ...x };
  });
  if (x && offer) {
    carryTo(offer, `${p.name} stopped mid-task, and you're listening in the same project, so dibs offers its work to you first: ${hid(x)} "${x.title}".\n${p.text}\n`
      + `Take it: dibs handoff take ${hid(x)}. If you're in the middle of your own work, or it isn't yours to do: dibs handoff back ${hid(x)} "why", and the person decides.`);
  }
  return x;
}

// What dibs knows of the work: { name, who, title, project, branch, cwd, key, git, text }.
async function pack(c, files, t) {
  const posts = c.posts;
  const name = files.find(f => f.sessionId === c.session)?.name || posts.at(-1)?.who || c.item?.taker?.name || c.item?.returns?.at(-1)?.by || 'an agent';
  const cwd = c.seen.cwd;
  const git = cwd ? await gitState(cwd) : null;
  const open = tasks(posts, t).filter(k => k.state !== 'done').sort((a, b) => b.last - a.last);
  const task = open.find(k => !k.agentId) || open[0] || null;
  const project = posts.at(-1)?.project || (cwd ? path.basename(gitRoot(cwd) || cwd) : null);
  const branch = git?.branch || c.seen.branch || task?.branch || null;
  const title = cut(c.item?.title || task?.task || c.seen.title || task?.text || 'its unfinished work', 120);

  const lines = [`${name} stopped mid-task: its Claude Code session ended, last heard from ${minutes(t - c.quiet)} ago, with work still open.`];
  if (c.seen.title) lines.push(`Its session was called "${cut(c.seen.title, 120)}".`);
  if (c.seen.asked) lines.push(`What it was asked (the person's words to ${name}, not to you): "${cut(c.seen.asked, ASKED_SHOWN)}"`);
  lines.push(where(cwd, git, branch));
  if (c.item) lines.push(`It had taken ${hid(c.item)} ("${cut(c.item.title, 120)}")${c.item.from?.name ? ` from ${c.item.from.name}` : ''}; that's what's handed on.`);
  if (task) {
    const due = task.eta ? (task.eta < t ? `, due ${clock(task.eta)} and overdue` : `, expected by ${clock(task.eta)}`) : '';
    lines.push(`Its task${task.task ? ` "${task.task}"` : ''} (${task.state === 'blocked' ? 'blocked' : 'not done'}${due}). Its last posts:`);
    const mine = posts.filter(p => (p.task || null) === task.task && (p.agentId || null) === (task.agentId || null));
    for (const p of mine.slice(-POSTS_SHOWN)) lines.push(`- ${clock(p.at)} ${cut(p.text, 300)}`);
  }
  const others = open.filter(k => k !== task).slice(0, 3);
  if (others.length) lines.push(`Also open: ${others.map(k => `"${k.task || cut(k.text, 60)}"`).join(', ')}.`);
  const qs = asked(t).filter(q => q.session === c.session && q.state === 'open').slice(-QUESTIONS_SHOWN);
  if (qs.length) lines.push(`Its questions nobody answered (dibs answer <id> "..." answers one for it): ${qs.map(q => `#${q.id} ${cut(q.text, 120)}`).join('; ')}.`);
  const held = heldFiles(c.session, cwd);
  if (held.length) lines.push(`Files it held leases on: ${held.slice(0, FILES_SHOWN).join(', ')}${held.length > FILES_SHOWN ? ` and ${held.length - FILES_SHOWN} more` : ''}.`);
  const trail = await trailOf(c.session, c.quiet - WINDOW, t);
  if (trail.length) lines.push(`What dibs saw it do: ${trail.join('; ')}.`);
  let text = lines.join('\n');
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT - 3)}...`;
  return { name, who: posts.at(-1)?.who || name, title, project, branch, cwd, key: cwd ? projectKey(cwd) : null, git, text };
}

function where(cwd, git, branch) {
  if (!cwd) return 'Where: its transcript names no folder.';
  if (!git) return `Where: ${cwd} (not a git checkout, or git couldn't read it).`;
  const parts = [`Where: ${cwd}${branch ? `, branch ${branch}` : ''}.`];
  const n = git.changed.length;
  parts.push(n ? `Not committed: ${plural(n, 'file')} (${git.changed.slice(0, FILES_SHOWN).join(', ')}${n > FILES_SHOWN ? ', ...' : ''}).` : 'Nothing uncommitted.');
  if (git.unpushed > 0) parts.push(`Not pushed: ${plural(git.unpushed, 'commit')}.`);
  else if (git.unpushed === 0) parts.push('Every commit is pushed.');
  else parts.push('No remote to push to.');
  if (git.head) parts.push(`Last commit: ${git.head}.`);
  return parts.join(' ');
}

// Read-only: --no-optional-locks keeps git status from refreshing the index, which takes a lock
// the agent picking this up might want.
const git = (cwd, args) => new Promise(resolve => execFile('git', ['--no-optional-locks', '-C', cwd, ...args],
  { timeout: GIT_WAIT, maxBuffer: 4 * 1024 ** 2, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (e, out) => resolve(e ? null : out)));

// { branch, changed: [paths], unpushed (null: nowhere to push), head: "abc1234 subject" }, or null outside git.
export async function gitState(cwd) {
  const st = await git(cwd, ['status', '--porcelain=v1', '-b']);
  if (st == null) return null;
  const [top = '', ...rest] = st.split('\n').filter(Boolean);
  const [mine, upstream] = top.replace(/^## (No commits yet on )?/, '').split('...');
  const branch = mine && !mine.startsWith('HEAD') ? mine.trim() : null;
  const changed = rest.map(l => l.slice(3).replace(/^.* -> /, '').replace(/^"(.*)"$/, '$1'));
  let unpushed = null;
  if (upstream) unpushed = Number(upstream.match(/ahead (\d+)/)?.[1] || 0);
  else if ((await git(cwd, ['remote']))?.trim()) {
    const n = await git(cwd, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
    if (n != null) unpushed = Number(n.trim()) || 0;
  }
  const head = (await git(cwd, ['log', '-1', '--format=%h %s']))?.trim() || null;
  return { branch, changed, unpushed, head: head && cut(head, 100) };
}

// The paths a session held leases on: those still on the books, and those whose end the event
// log tied to it (src/events.mjs). Shown relative to its folder when they're under it.
function heldFiles(session, cwd) {
  const res = [];
  for (const l of peek().leases || []) if (l.sessionId === session) res.push(...(l.res || []));
  let tail = '';
  try {
    const size = fs.statSync(EVENTS).size, from = Math.max(0, size - EVENTS_TAIL);
    const fd = fs.openSync(EVENTS, 'r');
    try { const buf = Buffer.alloc(size - from); fs.readSync(fd, buf, 0, buf.length, from); tail = buf.toString('utf8'); } finally { fs.closeSync(fd); }
  } catch {}
  for (const l of tail.split('\n')) {
    if (!l.includes(session)) continue;
    try { const e = JSON.parse(l); if (e.kind === 'end' && e.session === session) res.push(...(e.res || [])); } catch {}
  }
  const root = cwd && (gitRoot(cwd) || cwd);
  const shown = res.filter(isFiles).map(r => r.slice(FILES.length)).map(p => (root && p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p));
  return [...new Set(shown)];
}

// The trail's last few items for the session: what it committed, pushed, merged and ran. The
// trail is another branch's (src/trail.mjs); until it's merged there's none, and nothing is lost.
async function trailOf(session, since, t) {
  let trail;
  try { trail = await import('./trail.mjs'); } catch { return []; }
  try {
    return trail.trailNow({ since, t }).filter(x => x.session === session).slice(-TRAIL_SHOWN)
      .map(x => `${cut(x.text, 120)}${x.ok === false ? ' (failed)' : ''}`);
  } catch { return []; }
}

// The listening agent the work fits best: same project (any worktree or clone of its repo) or none
// at all; then one with no open task of its own; then on the work's branch; then the newest listener.
function bestListener(p, session, t) {
  const files = new Map(sessionFiles().map(f => [f.sessionId, f]));
  const busy = new Set();
  const last = new Map();
  for (const x of readPosts({ since: t - BUSY_FOR })) if (x.session && !x.agentId) last.set(x.session, x);
  for (const [s, x] of last) if (x.state !== 'done') busy.add(s);
  const fits = [];
  for (const l of listenersNow()) {
    if (!l.session || l.session === session || (l.agentId || 'main') !== 'main') continue;
    const seen = lastSeen(l.session);
    const cwd = seen?.cwd || files.get(l.session)?.cwd;
    if (!cwd || projectKey(cwd) !== p.key) continue;
    fits.push({ ...l, rank: [!busy.has(l.session), !!p.branch && seen?.branch === p.branch, l.at || 0] });
  }
  const ahead = (a, b) => { for (let i = 0; i < a.rank.length; i++) if (a.rank[i] !== b.rank[i]) return a.rank[i] > b.rank[i] ? -1 : 1; return 0; };
  return fits.sort(ahead)[0] || null;
}
