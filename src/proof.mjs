// Proof that a work item is done, from what dibs can check for itself rather than the agent's
// word: the last run of the agent's that passed since it took the item (events.jsonl), and a
// commit that exists in the repo (asked of git). A URL or a build number the agent names is kept
// too, marked as its word, since dibs can't check it.
//
// A proof is { at, items: [...] }, each item { kind, checked, at?, ... }: kind run, commit, url or
// build, and checked true only for what dibs verified. The finders below are the places it
// looks; a record of milestones kept as they happen (commits, runs, deploys) can be one more
// finder, and every reader (the page, the phone, dibs recap) shows its items without change.
import { execFileSync } from 'node:child_process';
import { readEvents } from './events.mjs';
import { now, clock, die } from './util.mjs';

// git answers in milliseconds; past this it's stuck on something (a lock, a slow disk) and the
// commit is left out rather than holding the close up.
const GIT_WAIT = 5000;
// A sha, a tag or a branch name: never one that starts with -, which git would read as a flag.
const REF = /^[\w./][\w./-]{0,99}$/;

function git(cwd, args) {
  try { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: GIT_WAIT, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
}

// The commit a name stands for in the repo at cwd, or null when there's none: { sha, at, subject }.
export function commitOf(cwd, ref) {
  const out = git(cwd, ['log', '-1', '--format=%H%x00%ct%x00%s', `${ref}^{commit}`, '--']);
  if (!out) return null;
  const [sha, ct, subject] = out.split('\0');
  return { sha, at: Number(ct) * 1000, subject: (subject || '').slice(0, 120) };
}

// The newest run of who's that passed since `since`, preferring a test suite. Only the last run on
// each resource counts: a suite that passed and then failed proves nothing, even run another way.
function passedRun({ who, since, t, events }) {
  if (!who) return null;
  const last = new Map();
  for (const e of events) {
    if (e.kind !== 'end' || e.type !== 'run' || e.who !== who || e.at < since || e.at > t) continue;
    last.set((e.res || []).join(','), e);
  }
  const passed = [...last.values()].filter(e => e.code === 0).sort((a, b) => b.at - a.at);
  const e = passed.find(e => (e.res || []).includes('test')) || passed[0];
  return e && { kind: 'run', checked: true, at: e.at, res: e.res || [], what: e.purpose || e.cmd || null, job: e.id ?? null };
}

// HEAD of the repo the agent closes from, when it was committed after the item was taken.
function headCommit({ since, cwd }) {
  const c = cwd && commitOf(cwd, 'HEAD');
  return c && c.at >= since - CLOCK_SLACK ? { kind: 'commit', checked: true, ...c } : null;
}
// git keeps commit times in whole seconds, and a commit can land in the second an item was taken.
const CLOCK_SLACK = 1000;

const FINDERS = [passedRun, headCommit];

// The proof for an item taken at `since` by the agent `who`, closed now from cwd. commit, url and
// build are what the agent named; a commit it names that git doesn't have stops the close
// (exit 1), since a proof that points nowhere is worse than none.
export function gather({ who, since = 0, t = now(), cwd = process.cwd(), commit, url, build, events } = {}) {
  const items = [];
  if (commit) {
    const c = REF.test(commit) ? commitOf(cwd, commit) : null;
    if (!c) die(`git has no commit ${commit} in ${cwd}. Nothing was closed: name a commit that exists there (git log), or leave out --commit.`, 1);
    items.push({ kind: 'commit', checked: true, ...c });
  }
  const ctx = { who, since, t, cwd, events: events || readEvents(t).filter(e => e.at >= since) };
  for (const find of FINDERS) {
    const x = find(ctx);
    if (x && !(x.kind === 'commit' && items.some(i => i.kind === 'commit'))) items.push(x);
  }
  if (url) items.push({ kind: 'url', checked: false, url: String(url).slice(0, 300) });
  if (build) items.push({ kind: 'build', checked: false, build: String(build).slice(0, 80) });
  return { at: t, items };
}

// The proof for a progress task, worked out when it's read: progress posts take no lock, so a
// task closed with dibs progress --done carries only what the event log shows.
export const runProof = ({ who, since, t, events }) => {
  const r = passedRun({ who, since, t, events });
  return { at: t, items: r ? [r] : [] };
};

const runName = i => ((i.res || []).includes('test') ? 'suite' : (i.res || []).join(',') || 'run');
const itemText = i => i.kind === 'run' ? `${runName(i)} passed ${clock(i.at)}`
  : i.kind === 'commit' ? `commit ${i.sha.slice(0, 7)}`
    : i.kind === 'url' ? i.url : `build ${i.build}`;

// "proved by: suite passed 12:04, commit 1a2b3c4", or "no proof": how a done item reads everywhere.
export function proofLine(p) {
  const items = Array.isArray(p?.items) ? p.items : [];
  const checked = items.filter(i => i.checked), named = items.filter(i => !i.checked);
  const word = named.length ? `${named.map(itemText).join(', ')}, on the agent's word` : '';
  if (!checked.length) return named.length ? `no proof dibs could check (${word})` : 'no proof';
  return `proved by: ${checked.map(itemText).join(', ')}${word ? `; ${word}` : ''}`;
}

// The proof as the page, the phone and --json read it.
export const proofView = p => {
  const items = Array.isArray(p?.items) ? p.items : [];
  return { proved: items.some(i => i.checked), line: proofLine(p), items };
};
