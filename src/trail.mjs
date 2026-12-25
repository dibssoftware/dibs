// The trail: what each agent got done, kept by dibs itself instead of by the agent remembering to
// post. A commit (with its subject), a push, a merge into main, a tag, a GitHub release or pull
// request, a build uploaded to App Store Connect, a publish: the guard hook notes each attempt
// (src/trailnote.mjs) and this checks afterwards that it happened, in the repo's reflogs or in the
// agent's own transcript. Test suites and deploys come from dibs run's own record of each run's end
// (src/events.mjs), with the -m purpose and the exit code. An attempt nothing confirms is left out:
// the trail says only what dibs can show happened.
//
// Read without any lock. Every source is appended to or read whole. Items carry auto: true, so no
// screen passes them off as the agent's own words.
import fs from 'node:fs';
import path from 'node:path';
import { TRAIL, TRAIL_OLDER } from './trailnote.mjs';
import { EVENTS, OLDER } from './events.mjs';
import { now, masked, die, dur, clock, deadline } from './util.mjs';
import { bold, dim, red } from './style.mjs';

// How long after an attempt its result may land in the reflog or the transcript: a commit's own
// hooks can run a test suite first. Past this, an attempt with no evidence is taken as failed.
const WINDOW = 15 * 6e4;
// Of a transcript, only what came after the attempt is read, and at most this much of it. A command's
// result nearly always comes right after it, so a little is read first: a day of attempts at 8 MB each
// was most of what the page and the apps waited on (4 of 7 s on a busy Mac, 2026-12-25).
const TX_READ = [256 * 1024, 8 * 1024 ** 2];
// Of a reflog, only the end: a year of commits is a few hundred KB, and the trail looks at a day.
const REFLOG_TAIL = 256 * 1024;
// Of the event log, the end: runs that ended in the last day on a busy Mac fit in a few MB.
const EVENTS_TAIL = 4 * 1024 ** 2;
// The branches a merge into counts as shipping.
const MAINS = new Set(['main', 'master', 'trunk', 'production', 'release']);
const VERSION = /^v?\d+\.\d+/;

const cut = (s, n = 90) => { const x = masked(String(s ?? '')).replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 3)}...` : x; };
const readJsonl = text => text.split('\n').flatMap(l => { if (!l) return []; try { return [JSON.parse(l)]; } catch { return []; } });

// Attempts noted since then, oldest first. A torn line is skipped.
export function readNotes(since = 0) {
  let raw = '';
  for (const f of [TRAIL_OLDER, TRAIL]) { try { raw += fs.readFileSync(f, 'utf8'); } catch {} }
  return readJsonl(raw).filter(n => typeof n.at === 'number' && n.at > since && typeof n.kind === 'string' && typeof n.sid === 'string');
}

// The last bytes of a file, from its first whole line.
function tail(file, max) {
  try {
    const size = fs.statSync(file).size, from = Math.max(0, size - max);
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      const text = buf.toString('utf8');
      return from > 0 ? text.slice(text.indexOf('\n') + 1) : text;
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
}

// Runs that ended since then, from the end of the event log.
export function recentEnds(since) {
  return readJsonl(tail(EVENTS, EVENTS_TAIL)).filter(e => e.kind === 'end' && e.at > since);
}

// A reflog's entries: { old, sha, at (ms), msg }. Git writes seconds.
function reflog(file) {
  const out = [];
  for (const l of tail(file, REFLOG_TAIL).split('\n')) {
    const m = l.match(/^([0-9a-f]+) ([0-9a-f]+) .*? (\d+) [+-]\d{4}\t(.*)$/);
    if (m) out.push({ old: m[1], sha: m[2], at: Number(m[3]) * 1000, msg: m[4] });
  }
  return out;
}

// This call's result in the agent's transcript: { ok, at }, or null while it isn't there.
// Claude Code writes a tool_result with is_error when a Bash command exits non-zero.
function transcript(n) {
  if (!n.tx || !n.tool) return null;
  try {
    const fd = fs.openSync(n.tx, 'r');
    try {
      const size = fs.fstatSync(fd).size, from = Math.min(n.txAt || 0, size);
      for (const most of TX_READ) {
        const buf = Buffer.alloc(Math.min(size - from, most));
        fs.readSync(fd, buf, 0, buf.length, from);
        const r = resultIn(buf.toString('utf8'), n);
        if (r || size - from <= most) return r;
      }
    } finally { fs.closeSync(fd); }
  } catch {}
  return null;
}
function resultIn(text, n) {
  const key = `"tool_use_id":"${n.tool}"`;
  for (let i = text.indexOf(key); i >= 0; i = text.indexOf(key, i + 1)) {
    const line = text.slice(text.lastIndexOf('\n', i) + 1, (text.indexOf('\n', i) + 1 || text.length + 1) - 1);
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    const r = (Array.isArray(j?.message?.content) ? j.message.content : []).find(c => c?.type === 'tool_result' && c.tool_use_id === n.tool);
    if (r) return { ok: r.is_error !== true, at: Date.parse(j.timestamp) || null };
  }
  return null;
}

function tagExists(cd, name) {
  if (fs.existsSync(path.join(cd, 'refs', 'tags', name))) return true;
  try { return fs.readFileSync(path.join(cd, 'packed-refs'), 'utf8').split('\n').some(l => l.endsWith(` refs/tags/${name}`)); } catch { return false; }
}

const repoName = n => path.basename(n.dir || '') || null;

// The reflog entries this attempt made: from the one that moved HEAD off where it stood when the
// hook saw the command (the same second can hold someone else's commit just before), each with the
// branch it landed on, following any checkout the command made on the way.
function afterHead(entries, n) {
  const from = n.head ? entries.findIndex(e => e.old === n.head) : 0;
  if (from < 0) return [];
  let branch = n.branch || null;
  return entries.slice(from).map(e => {
    const to = e.msg.match(/^checkout: moving from .+ to (.+)$/)?.[1];
    if (to) branch = /^[0-9a-f]{7,}$/.test(to) ? null : to;
    return { ...e, branch };
  });
}

// What one attempt came to: { items, final }. final: nothing later can change it, so it's kept.
// until: when the next attempt in the same checkout began, which ends this one's window.
export function settle(n, t = now(), until = Infinity) {
  const r = transcript(n);
  if (r?.at && r.at < n.at - 1000) return { items: [], final: true };   // a result from before the attempt is someone else's
  const end = Math.min(r?.at ? r.at + 1000 : n.at + WINDOW, until, t);
  const over = !!r || t > n.at + WINDOW;
  const inWindow = e => e.at >= Math.floor(n.at / 1000) * 1000 - 1000 && e.at <= end;
  const who = { at: n.at, who: n.who || 'an agent', session: n.sid, ...(n.agentId && { agentId: n.agentId }), ...(n.label && { label: n.label }),
    ...(repoName(n) && { repo: repoName(n) }), ...(n.branch && { branch: n.branch }), auto: true };
  const id = `${n.sid}:${n.tool || n.at}`;
  const item = (kind, text, more = {}) => ({ id: `${id}:${kind}${more.sha ? `:${more.sha}` : ''}`, ...who, kind, ok: true, text, ...more });
  const head = n.gd ? afterHead(reflog(path.join(n.gd, 'logs', 'HEAD')).filter(inWindow), n) : [];
  if (n.kind === 'commit') {
    const commits = head.filter(e => /^commit( \([\w ]+\))?: /.test(e.msg));
    return { final: over, items: commits.map(e => item('commit', `committed "${cut(e.msg.replace(/^commit[^:]*: /, ''), 80)}"${e.branch ? ` to ${e.branch}` : ''}`,
      { at: Math.max(e.at, n.at), sha: e.sha.slice(0, 7), ...(e.branch && { branch: e.branch }) })) };
  }
  if (n.kind === 'merge') {
    const m = head.find(e => /^(merge |commit \(merge\): )/.test(e.msg));
    if (!m) return { final: over, items: [] };
    const from = n.from || m.msg.match(/^merge ([^:]+):/)?.[1] || 'a branch';
    const into = m.branch || 'its branch';
    return { final: over, items: [item('merge', `merged ${cut(from, 40)} into ${into}`, { at: Math.max(m.at, n.at), sha: m.sha.slice(0, 7), ...(m.branch && { branch: m.branch }), ...(MAINS.has(into) && { ships: true }) })] };
  }
  if (n.kind === 'push') {
    const refs = n.refs?.length ? n.refs.map(x => x.replace(/^\+/, '').split(':').pop().replace(/^refs\/(heads|tags)\//, '')) : n.branch ? [n.branch] : [];
    const remote = n.remote || 'origin';
    let ok = r ? r.ok : null;
    // No transcript (another agent program): the remote branch's own reflog says a push landed.
    if (ok == null && n.cd && refs.length) ok = refs.some(b => reflog(path.join(n.cd, 'logs', 'refs', 'remotes', remote, b)).some(e => inWindow(e) && /^update by push/.test(e.msg))) || null;
    if (!ok) return { final: over, items: [] };
    const what = n.tags ? 'its tags' : refs.length ? refs.map(x => cut(x, 40)).join(', ') : 'its branch';
    return { final: true, items: [item('push', `pushed ${what} to ${cut(remote, 30)}`, { ...(refs.some(x => MAINS.has(x)) && { main: true }) })] };
  }
  if (n.kind === 'tag') {
    // The tag itself is the evidence: a command that made it and then failed (the push after it) still made it.
    if (n.had || !n.cd || !tagExists(n.cd, n.name)) return { final: over || !!n.had, items: [] };
    return { final: true, items: [item('tag', `tagged ${cut(n.name, 40)}`, VERSION.test(n.name) ? { ships: true } : {})] };
  }
  // The rest leave no trace on this Mac: only the transcript says whether they worked.
  if (!r) return { final: over, items: [] };
  const sentence = {
    release: ok => (ok ? `published release ${cut(n.name || '', 40)} on GitHub` : `tried to publish release ${cut(n.name || '', 40)} on GitHub, and it failed`),
    pr: ok => (ok ? `opened a pull request${n.branch ? ` from ${n.branch}` : ''}` : null),
    prmerge: ok => (ok ? `merged pull request ${cut(n.name || '', 20)}`.trim() : null),
    upload: ok => (ok ? 'uploaded a build to App Store Connect' : 'tried to upload a build to App Store Connect, and it failed'),
    publish: ok => (ok ? 'published a package' : 'tried to publish a package, and it failed'),
    // A command the guard let through only because the person said yes (src/doors.mjs).
    door: ok => `${ok ? 'ran' : 'tried, and failed at,'} ${cut(n.what || n.door || 'a one-way command', 80)} under ${n.yesBy || 'the person'}'s yes (${n.yes})`,
  }[n.kind];
  const text = sentence?.(r.ok);
  if (!text) return { final: true, items: [] };
  const ships = r.ok && ['release', 'upload', 'publish'].includes(n.kind);
  return { final: true, items: [{ ...item(n.kind, text, ships ? { ships: true } : {}), ok: r.ok, at: r.at || n.at }] };
}

// A run's end, as a trail item: test suites and deploys only. Builds and simulator runs are the
// steps on the way, not news. A stopped run (128 and up) was stopped, not failed.
const label = e => {
  const p = typeof e.purpose === 'string' ? e.purpose.replace(/^guard: /, '') : '';
  return cut(p || e.cmd || (e.res || []).join(','), 80);
};
export function runItem(e) {
  if (e.kind !== 'end' || e.type !== 'run' || e.code == null || e.code >= 128 || !Array.isArray(e.res)) return null;
  const kind = e.res.some(r => r === 'test' || r === 'playwright' || r.startsWith('playwright:')) ? 'test' : e.res.some(r => r === 'deploy' || r.startsWith('deploy:')) ? 'deploy' : null;
  if (!kind) return null;
  const ok = e.code === 0;
  const what = label(e);
  const text = kind === 'test' ? (ok ? `tests passed: ${what}` : `tests failed (exit ${e.code}): ${what}`) : (ok ? `deployed: ${what}` : `deploy failed (exit ${e.code}): ${what}`);
  return { id: `run:${e.id}:${e.at}`, at: e.at, who: e.who, ...(e.label && { label: e.label }), kind, ok, code: e.code, key: e.purpose ? `-m ${e.purpose}` : e.key || what, text, auto: true };
}

// The same test run (the same -m, or the same command), over and over, is one line: how it ended, and how often it failed on the way.
// Only when nothing else of that agent's came between: a failure, a commit, a pass is the story.
export function story(items) {
  const out = [];
  const lastOf = new Map();
  for (const x of [...items].sort((a, b) => a.at - b.at)) {
    const prev = lastOf.get(x.who);
    if (prev && prev.kind === x.kind && x.kind === 'test' && prev.key === x.key) {
      const fails = (prev.fails || 0) + (prev.ok ? 0 : 1);
      const merged = { ...x, runs: (prev.runs || 1) + 1, ...(fails && { fails }) };
      if (x.ok && fails) merged.text = `${x.text} (after ${fails} failed ${fails === 1 ? 'run' : 'runs'})`;
      out[out.indexOf(prev)] = merged;
      lastOf.set(x.who, merged);
      continue;
    }
    out.push(x);
    lastOf.set(x.who, x);
  }
  return out;
}

// Results that can't change any more, by attempt, so a page asking every few seconds reads each
// reflog and transcript only until its attempt is settled.
const settled = new Map();
const SETTLED_MAX = 5000;

// The trail since then, oldest first. events: run ends, when the caller has them already.
export function trailNow({ since, t = now(), events = null } = {}) {
  const notes = readNotes(since - WINDOW);
  const items = [];
  // An attempt's window ends where the next one in the same checkout begins.
  const next = new Map();
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];
    n.until = next.get(n.gd || n.dir) ?? Infinity;
    if (['commit', 'merge'].includes(n.kind)) next.set(n.gd || n.dir, n.at);
  }
  for (const n of notes) {
    const key = `${n.sid}|${n.tool || ''}|${n.at}|${n.kind}|${n.name || ''}`;
    let r = settled.get(key);
    if (!r) {
      try { r = settle(n, t, n.until); } catch { r = { items: [], final: false }; }
      if (r.final) { settled.set(key, r); if (settled.size > SETTLED_MAX) settled.delete(settled.keys().next().value); }
    }
    items.push(...r.items);
  }
  // Git keeps whole seconds, so a commit can fall in the window of the attempt just before it too
  // (one that failed, or merged nothing): it's the latest attempt's.
  const bySha = new Map();
  for (const x of items) if (x.sha) bySha.set(`${x.kind}:${x.sha}`, x);
  const runs = (events || recentEnds(since)).map(runItem).filter(Boolean);
  const all = [...items.filter(x => !x.sha || bySha.get(`${x.kind}:${x.sha}`) === x), ...runs];
  return story(all.filter(x => x.at > since && x.at <= t));
}

// Per agent, what the trail says, as one line: the big things first, then how many commits.
export function summary(items) {
  const by = new Map();
  for (const x of items) by.set(x.who, [...(by.get(x.who) || []), x]);
  return [...by].map(([who, xs]) => {
    const commits = xs.filter(x => x.kind === 'commit');
    const rest = xs.filter(x => x.kind !== 'commit' && x.kind !== 'push');
    const pushes = xs.filter(x => x.kind === 'push');
    const parts = [...rest.filter(x => x.ships || !x.ok), ...rest.filter(x => !x.ships && x.ok)].map(x => x.text);
    if (commits.length === 1) parts.push(commits[0].text);
    else if (commits.length) parts.push(`${commits.length} commits, the last "${commits.at(-1).text.match(/"(.*)"/)?.[1] || ''}"`);
    if (pushes.length) parts.push(pushes.at(-1).text);
    return { who, at: Math.max(...xs.map(x => x.at)), text: parts.join('; '), n: xs.length };
  }).sort((a, b) => b.at - a.at);
}

// dibs trail [--since 2h|09:00] [--agent name] [--json]
export function trail(args) {
  let since = now() - 864e5 / 2, json = false, agent = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') json = true;
    else if (a === '--agent') agent = args[++i] ?? die('--agent needs a name, as on the board');
    else if (a === '--since') {
      const v = args[++i] ?? die('--since needs a value: how long ago (2h, 30m) or a clock time (09:00)');
      const m = String(v).match(/^(\d+(?:\.\d+)?)([mhd])$/);
      if (m) since = now() - parseFloat(m[1]) * { m: 6e4, h: 36e5, d: 864e5 }[m[2]];
      else {
        const at = deadline(v);
        if (!at) die(`--since takes how long ago (2h, 30m) or a clock time (09:00), not ${v}`);
        since = at > now() ? at - 864e5 : at;
      }
    } else die(`dibs trail takes --since, --agent and --json, not ${a}`);
  }
  const t = now();
  const items = trailNow({ since, t }).filter(x => !agent || x.who === agent);
  if (json) return console.log(JSON.stringify(items));
  if (!items.length) return console.log(`dibs saw no commits, pushes, merges, releases, uploads, test suites or deploys${agent ? ` from ${agent}` : ''} since ${clock(since)}.`);
  console.log(bold(`What dibs saw agents do since ${clock(since)} (${dur(t - since)} ago), from git, their transcripts and dibs run:`));
  for (const { who } of summary(items)) {
    console.log(`\n  ${bold(who)}`);
    for (const x of items.filter(y => y.who === who)) {
      const line = `${x.text}${x.repo ? dim(` in ${x.repo}`) : ''}${x.label ? dim(` (${x.label})`) : ''}`;
      console.log(`    ${dim(clock(x.at))}  ${x.ok ? line : red(line)}`);
    }
  }
}
