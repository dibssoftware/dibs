// dibs who knows <path or words>: which other agent to ask, from what dibs already knows. No
// model reads anything: the answer is the agents' own tool calls (src/about.mjs reads which files
// each edited and read from Claude Code's transcripts), their file leases now and lately, their
// dibs runs, their progress tasks, and their session's title, first prompt and branch. Each
// match is weighed by kind and by how long ago it happened, and an agent that can hear a message
// soon (listening, or working) ranks above one that's idle; one whose session ended last.
//
// dibs tell --who-knows <path or words> "..." sends to the best one that's still running, so
// agents ask each other first and bring the person only what can't be undone.
//
// Read without any lock: every source is appended to, or replaced by rename.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.mjs';
import { readEvents } from './events.mjs';
import { read as readPosts, tasks as progressTasks } from './progress.mjs';
import { threadsJson, listening } from './talk.mjs';
import { about, touched } from './about.mjs';
import { sessionFiles, makeAlive, identity } from './proc.mjs';
import { peek } from './state.mjs';
import { FILES, isFiles, fileRes, overlap, short, gitRoot, projectKey } from './files.mjs';
import { named, minutes } from './plain.mjs';
import { die, now, masked } from './util.mjs';
import { bold, dim } from './style.mjs';

const MAIN = 'main';
// Edits, reads and posts this old still count. Runs and leases a week back, since "who ran the
// iOS build last" may mean days ago; their weight has halved many times by then.
const RECENT = 24 * 36e5;
const RUNS_BACK = 7 * 864e5;
// Something that happened this long ago counts half as much as something happening now.
const HALF_LIFE = 3 * 36e5;
// How much one match says about knowing it. Holding a lease or running a job now says most;
// having read a file, or having been asked about it in the session's first prompt, says least.
const WEIGHT = { lease: 6, running: 4, edited: 4, held: 3, task: 3, title: 3, ran: 2.5, branch: 2, read: 1.5, asked: 1.5, project: 1 };
// How soon a message would reach it (src/talk.mjs reacher): a match that can't answer soon ranks lower.
const REACH = { listening: 1.25, working: 1, command: 0.9, idle: 0.7, ended: 0.2, unknown: 0.2 };
const REACH_WORDS = { listening: 'listening', working: 'working', command: 'outside Claude Code (hears with its next dibs command)',
  idle: "idle and not listening (hears when it next works)", ended: 'its session has ended', unknown: "dibs can't reach it by name" };
// The plain list shows this many; --all shows every match.
const SHOWN = 5;
// Words that say what kind of question it is, not what it's about.
const STOP = new Set(['who', 'whos', 'what', 'which', 'is', 'are', 'was', 'were', 'the', 'an', 'on', 'in', 'of', 'for', 'to', 'at', 'by', 'it',
  'knows', 'know', 'about', 'working', 'works', 'work', 'worked', 'ran', 'run', 'runs', 'running', 'last', 'did', 'does', 'do', 'has', 'have',
  'had', 'with', 'me', 'my', 'and', 'or', 'recently', 'lately', 'latest', 'touched', 'edited', 'changed', 'owns', 'any', 'anyone', 'someone', 'stuff', 'thing', 'things', 'code', 'part']);
// What the built-in resources are for, in the words agents ask with ("who ran the iOS build").
const RES_WORDS = { 'xcode-build': 'xcode build ios macos iphone swift app', sim: 'simulator ios iphone app', 'sim-own': 'simulator ios iphone app',
  playwright: 'playwright browser web e2e', test: 'tests suite', deploy: 'deploy ship release', heavy: 'heavy' };

const FOLD = ['darwin', 'win32'].includes(process.platform);
const fold = s => (FOLD ? s.toLowerCase() : s);
const tokens = s => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// The question, read once: a path or glob when it looks like one, else the words that matter.
export function question(text, cwd = process.cwd()) {
  const q = text.trim();
  const root = gitRoot(cwd) || cwd;
  const pathy = !/\s/.test(q) && (/[/*?]/.test(q) || /\.\w+$/.test(q) || q.startsWith('~') || fs.existsSync(path.resolve(root, q)));
  if (pathy) {
    const rel = q.replace(/^\.\//, '').replace(/\/+$/, '');
    // A relative path also matches the same place in any other project: an agent asking about
    // src/payments from another repo, or about a file name alone, still finds who edited it.
    const tail = /^[~/.]|[*?]/.test(rel) ? null : fold(rel);
    return { kind: 'path', text: q, res: fileRes(FILES + q, cwd), tail };
  }
  const words = [...new Set(tokens(q).filter(w => w.length > 1 && !STOP.has(w)))];
  return { kind: 'words', text: q, words };
}

// Does the absolute path p fall under the question's path?
function onPath(q, p) {
  if (!p) return false;
  const bare = p.replace(/\/\*\*?$/, '');
  if (q.res && overlap(q.res, FILES + p)) return true;
  return !!q.tail && `${fold(bare)}/`.includes(`/${q.tail}/`);
}

// Does text hold the question's words? One or two words: all of them; more: two in three.
// A word matches the start of one in the text (payment, payments), or anywhere in a long one (build, xcodebuild).
function hasWords(q, text) {
  if (!q.words.length) return false;
  const have = tokens(text);
  const got = q.words.filter(w => have.some(h => h.startsWith(w) || (w.length >= 4 && h.includes(w)))).length;
  return got >= (q.words.length <= 2 ? q.words.length : Math.ceil(q.words.length * 2 / 3));
}

const matches = (q, p) => (q.kind === 'path' ? onPath(q, p) : hasWords(q, p));

// Every agent dibs knows of: each thread (what dibs tell reaches), and each Claude Code session
// running here that has no thread yet. { name, session, agentId, reach, about }.
function agents(t) {
  const list = threadsJson(t, null, { described: true }).threads
    .map(th => ({ name: th.to, session: th.session || null, agentId: th.agentId || MAIN, reach: th.reach || 'unknown', about: th.about || {} }));
  const files = sessionFiles();
  const up = makeAlive(files.map(f => f.pid));
  const on = listening();
  for (const f of files.sort((a, b) => b.updated - a.updated)) {
    // A session without a name can't be told anything by name; one already listed is its thread.
    if (!f.name || list.some(a => a.session === f.sessionId && a.agentId === MAIN)) continue;
    const reach = !up(f.pid) ? 'ended' : on.has(`${f.sessionId}|${MAIN}`) ? 'listening' : f.status === 'idle' ? 'idle' : 'working';
    list.push({ name: f.name, session: f.sessionId, agentId: MAIN, reach, about: about(f.sessionId, MAIN) || {} });
  }
  return list;
}

const ago = (t, at) => (t - at < 6e4 ? 'just now' : `${minutes(t - at)} ago`);
const cut = (s, n) => { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3).trimEnd()}...` : s; };
const shown = (p, cwd) => short(FILES + p, cwd).slice(FILES.length);
const what = x => (x.purpose ? `"${cut(x.purpose, 60)}"` : x.cmd ? `"${cut(masked(String(x.cmd)), 60)}"` : '');

// The ranked matches for question q, best first: [{ name, reach, score, why: [{ kind, text, at }],
// branch, project, title }]. me: the caller's name and session, left out. Pure over its inputs
// but for the files it reads to compare paths, so tests can hand in what they need.
export function rank(q, { agents: list, leases = [], events = [], posts = [], touches = new Map(), me = {}, cwd = process.cwd(), cfg = {}, t = now() }) {
  const found = new Map();
  const bySession = new Map(list.map(a => [`${a.session}|${a.agentId}`, a]));
  const byName = new Map();
  for (const a of list) if (!byName.has(a.name) || a.agentId === MAIN) byName.set(a.name, a);
  // Who did it: the agent by session (and subagent, while it runs), else by the name it ran under.
  const whose = ({ session, agentId, who }) => {
    const sub = session && agentId && agentId !== MAIN && bySession.get(`${session}|${agentId}`);
    if (sub && sub.reach !== 'ended') return { a: sub };
    const lead = session && bySession.get(`${session}|${MAIN}`);
    if (lead) return { a: lead, viaSub: !!sub || (!!agentId && agentId !== MAIN) };
    if (!who) return null;
    if (!byName.has(who)) byName.set(who, { name: who, session: null, agentId: MAIN, reach: 'unknown', about: {} });
    return { a: byName.get(who) };
  };
  const add = (owner, kind, text, at = null) => {
    if (!owner) return;
    const { a, viaSub } = owner;
    if (a.name === me.name || (me.session && a.session === me.session)) return;
    let f = found.get(a);
    if (!f) found.set(a, f = { a, ev: [] });
    f.ev.push({ kind, text: viaSub ? `${text} (through a subagent)` : text, at, w: WEIGHT[kind] * (at ? 0.5 ** (Math.max(0, t - at) / HALF_LIFE) : 1) });
  };
  const resText = r => `${r} ${isFiles(r) ? '' : `${named(cfg, r).label} ${RES_WORDS[r] || ''}`}`;

  for (const l of leases) {
    const owner = whose({ session: l.sessionId, agentId: l.agentId, who: l.who });
    const files = l.res.filter(isFiles);
    const onFiles = q.kind === 'path' ? files.some(r => onPath(q, r.slice(FILES.length))) : files.length && hasWords(q, `${files.join(' ')} ${l.purpose || ''}`);
    if (onFiles) add(owner, 'lease', `holds ${files.map(r => shown(r.slice(FILES.length), cwd)).join(', ')} now`);
    else if (l.kind === 'run' && q.kind === 'words' && hasWords(q, `${l.res.map(resText).join(' ')} ${l.cmd || ''} ${l.purpose || ''}`))
      add(owner, 'running', `is running ${l.res.join(',')} ${what(l)} now`.trim());
  }
  const live = new Set(leases.map(l => l.id));
  for (const e of events) {
    if (t - e.at > RUNS_BACK || live.has(e.id) || !Array.isArray(e.res)) continue;
    const owner = () => whose({ who: e.who });
    const files = e.res.filter(isFiles);
    if (e.kind === 'start' && files.length && files.some(r => matches(q, r.slice(FILES.length))))
      add(owner(), 'held', `held ${files.map(r => shown(r.slice(FILES.length), cwd)).join(', ')} ${ago(t, e.at)}`, e.at);
    else if (e.kind === 'end' && e.type === 'run' && q.kind === 'words' && hasWords(q, `${e.res.map(resText).join(' ')} ${e.cmd || ''} ${e.purpose || ''}`))
      add(owner(), 'ran', `ran ${e.res.join(',')} ${what(e)} ${ago(t, e.at)}${e.code ? ` (exit ${e.code})` : ''}`.replace(/ +/g, ' '), e.at);
  }
  for (const k of progressTasks(posts, t)) {
    if (k.state === 'expired') continue;
    const said = `${k.task || ''} ${k.text}`;
    const hit = q.kind === 'words' ? hasWords(q, said) : (q.tail && fold(said).includes(q.tail)) || (q.res && said.includes(q.res.slice(FILES.length)));
    if (hit) add(whose({ session: k.session, agentId: k.agentId, who: k.who }), 'task', `${k.state === 'done' ? 'finished' : 'is on'} task ${k.task || '(untitled)'}: "${cut(k.text, 80)}"`, k.last);
  }
  // A path inside a git project: an agent working in that project knows a little about it.
  const dir = q.kind === 'path' && q.res && !/[*?]/.test(q.res) ? path.dirname(q.res.slice(FILES.length)) : null;
  const project = dir && gitRoot(dir) ? projectKey(dir) : null;
  for (const [a, x] of touches) {
    for (const f of x.files) {
      if (!matches(q, f.path)) continue;
      add(whose({ session: a.session, agentId: f.agentId, who: a.name }), f.how, `${f.how} ${shown(f.path, cwd)} ${ago(t, f.at)}`, f.at);
    }
    if (project && x.cwd && projectKey(x.cwd) === project) add({ a }, 'project', `works in ${path.basename(x.cwd)}`);
  }
  if (q.kind === 'words') {
    for (const a of list) {
      const ab = a.about || {};
      if (ab.title && hasWords(q, ab.title)) add({ a }, 'title', `has a session titled "${cut(ab.title, 70)}"`);
      else if (ab.brief && hasWords(q, ab.brief)) add({ a }, 'title', `was given "${cut(ab.brief, 70)}"`);
      if (ab.branch && hasWords(q, ab.branch)) add({ a }, 'branch', `is on branch ${ab.branch}`);
      if (ab.asked && hasWords(q, ab.asked)) add({ a }, 'asked', `was asked "${cut(ab.asked, 70)}"`);
    }
  }

  const out = [];
  for (const { a, ev } of found.values()) {
    // The best match of each kind counts in full; more of the same (fifty edits) adds a little.
    const best = new Map();
    for (const e of ev) if (!best.has(e.kind) || e.w > best.get(e.kind).w) best.set(e.kind, e);
    const known = [...best.values()].reduce((n, e) => n + e.w, 0) + Math.min(ev.length - best.size, 20) * 0.05;
    const why = [...best.values()].sort((x, y) => y.w - x.w).map(({ kind, text, at }) => ({ kind, text, ...(at && { at }) }));
    out.push({ name: a.name, reach: a.reach, score: Math.round(known * (REACH[a.reach] ?? 0.2) * 100) / 100, why,
      ...(a.about?.project && { project: a.about.project }), ...(a.about?.branch && { branch: a.about.branch }), ...(a.about?.title && { title: a.about.title }) });
  }
  return out.sort((x, y) => y.score - x.score);
}

// Everything rank needs, read from this machine. cwd: where relative paths start.
export function lookup(text, { cwd = process.cwd(), t = now() } = {}) {
  const q = question(text, cwd);
  if (q.kind === 'words' && !q.words.length) return { q, found: [] };
  const list = agents(t);
  const touches = new Map();
  for (const a of list) {
    if (!a.session || a.agentId !== MAIN) continue;
    const x = touched(a.session, t - RECENT);
    if (x) touches.set(a, x);
  }
  const id = identity();
  const me = { name: id.agent || id.who, session: process.env.CLAUDE_CODE_SESSION_ID || sessionFiles().find(f => f.pid === id.spid)?.sessionId || null };
  const st = peek();
  const up = makeAlive(st.leases.map(l => l.pid).filter(Boolean));
  const leases = st.leases.filter(l => Array.isArray(l.res) && (l.kind !== 'hold' || !l.expires || t < l.expires) && (!l.pid || up(l.pid)));
  const found = rank(q, { agents: list, leases, events: readEvents(t).filter(e => t - e.at <= RUNS_BACK), posts: readPosts({ since: t - RECENT }),
    touches, me, cwd, cfg: loadConfig(), t });
  return { q, found };
}

// One match as a line: "web-app: edited src/payments/charge.ts 12 min ago, on branch fix-refunds, listening".
export function line(m, n = 3) {
  const said = m.why.slice(0, n).map(w => w.text);
  if (m.branch && !m.why.some(w => w.kind === 'branch')) said.push(`on branch ${m.branch}`);
  said.push(REACH_WORDS[m.reach] || m.reach);
  return `${m.name}: ${said.join(', ')}`;
}

// The match a message should go to: the best one dibs tell can reach and that's still running.
export const reachable = m => m.reach !== 'ended' && m.reach !== 'unknown';

const nothing = q => `nobody here has edited, held, run or posted about ${q.kind === 'path' ? q.text : `"${q.text}"`} lately (exit 1: nothing matched).`
  + ' Look for yourself, or ask the person if the next step can\'t be undone: dibs question "..." --one-way "..."';

// dibs who knows <path or words> [--all] [--json]
export function whoKnows(args) {
  const json = args.includes('--json'), all = args.includes('--all');
  const bad = args.find(a => a.startsWith('-') && a !== '--json' && a !== '--all');
  if (bad) die(`unknown flag ${bad}. Try: dibs who knows src/payments, or dibs who knows "the login page"`);
  const text = args.filter(a => a !== '--json' && a !== '--all').join(' ').trim();
  if (!text) die('who knows what? dibs who knows src/payments, dibs who knows "the login page", dibs who knows "iOS build"');
  const { q, found } = lookup(text);
  if (json) {
    console.log(JSON.stringify({ query: text, kind: q.kind, agents: found }, null, 1));
    if (!found.length) process.exitCode = 1;
    return;
  }
  if (!found.length) die(nothing(q), 1);
  const list = all ? found : found.slice(0, SHOWN);
  console.log(bold(`Who knows ${q.kind === 'path' ? q.text : `"${q.text}"`}, best first:`));
  for (const m of list) console.log(`  ${line(m)}`);
  if (found.length > list.length) console.log(dim(`  ${found.length - list.length} more: dibs who knows ${args.join(' ')} --all`));
  const best = found.find(reachable);
  console.log(dim(best ? `Ask the best one still running: dibs tell --who-knows ${shellWord(text)} "..." --wait 5m (it goes to ${best.name})`
    : 'None of them is running now, so nobody can answer. Look for yourself, or ask the person if it can\'t be undone.'));
}

const shellWord = s => (/^[\w.,/@:=+-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

// For dibs tell --who-knows: { to, line } for the agent to send to, or exits 1 naming who else matched.
export function pick(text) {
  const { q, found } = lookup(text);
  const best = found.find(reachable);
  if (best) return { to: best.name, line: line(best), why: best.why[0]?.text || '' };
  if (!found.length) die(`${nothing(q)} Nothing was sent.`, 1);
  die(`only agents that aren't running now match ${q.kind === 'path' ? q.text : `"${q.text}"`} (exit 1: nothing matched): ${found.slice(0, 3).map(m => line(m, 1)).join('; ')}. Nothing was sent.`, 1);
}
