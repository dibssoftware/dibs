// The review gate: the guard hook's check that a merge into main has another agent's approving
// review (dibs review, src/reviews.mjs), in projects whose .dibs.json asks for one:
//   { "reviewBeforeMerge": true }              merges into main or master
//   { "reviewBeforeMerge": ["main", "release"] }  merges into these
// The hook loads this only for a Bash command that mentions git merge or gh pr merge
// (src/guard.mjs), so every other call never pays for it. A project that asks for nothing costs a
// few file reads and no git; one that does costs one git rev-parse. Anything it can't make out
// lets the command through: the hook never breaks a session.
//
// src/reviews.mjs reads the same files through here, so `dibs review check` and the hook agree.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { commands, expand } from './files.mjs';

// The same folder as config.mjs's HOME, worked out here because the hook loads no other module.
const DIBS_HOME = process.env.DIBS_HOME || path.join(os.homedir(), '.dibs');
export const REVIEWS = path.join(DIBS_HOME, 'reviews.json');
const RULE_FILE = '.dibs.json';
export const DEFAULT_INTO = ['main', 'master'];
// git answers in milliseconds; past this it's stuck on a lock or a slow disk, and the merge goes through.
const GIT_WAIT = 2000;
// A ref as a word, never one git would read as a flag.
const REF = /^[\w./@{}~^-]{1,200}$/;

export function git(cwd, args, wait = GIT_WAIT) {
  try { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: wait, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
}

// The branches a merge into needs an approving review, from every .dibs.json in dir and the
// folders above it; null when none asks. A file that can't be read asks for nothing.
export function guarded(dir) {
  let into = null;
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    let r = null;
    try { r = JSON.parse(fs.readFileSync(path.join(d, RULE_FILE), 'utf8')); } catch {}
    const v = r?.reviewBeforeMerge;
    const list = v === true ? DEFAULT_INTO : Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : [];
    if (list.length) into = [...new Set([...(into || []), ...list])];
    if (path.dirname(d) === d) return into;
  }
}

// Writes are renames, so reading without the lock always sees a whole file.
export function readReviews() {
  try { return JSON.parse(fs.readFileSync(REVIEWS, 'utf8')).reviews || []; } catch { return []; }
}

// Where a review of this commit stands, newest first: { approved, open, changes, older } for the
// sha in the repo (its git common dir), with pr standing in for the sha when only a pull request
// number is known. older: an approval of the same branch at another commit.
export function standing(list, { repo, sha = null, pr = null, branch = null }) {
  const mine = list.filter(r => r.repo === repo).sort((a, b) => (b.answeredAt || b.at) - (a.answeredAt || a.at));
  const hit = r => (sha ? r.head === sha || (sha.length < 40 && r.head.startsWith(sha)) : pr != null && r.pr === pr);
  return {
    approved: mine.find(r => hit(r) && r.state === 'approved') || null,
    open: mine.find(r => hit(r) && r.state === 'open') || null,
    changes: mine.find(r => hit(r) && r.state === 'changes') || null,
    older: branch ? mine.find(r => !hit(r) && r.branch === branch && r.state === 'approved') || null : null,
  };
}

const short = sha => String(sha || '').slice(0, 7);
const rid = r => `r${r.id}`;
const word = s => (/^[\w.,/@:=+-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`);

// What one git or gh command merges: { dir, kind: 'git' | 'gh', refs: [...], pr, matchHead }, or
// null when it merges nothing new (--abort, --continue) or isn't a merge.
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
const MERGE_VALUED = new Set(['-m', '-F', '-s', '-X', '--message', '--file', '--strategy', '--strategy-option', '--cleanup', '--into-name']);
const GH_VALUED = new Set(['-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit', '-R', '--repo']);
function mergeOf(name, args, dir) {
  const t = args.map(w => (w.opaque ? null : w.text));
  if (name === 'git') {
    let i = 0;
    for (; i < t.length; i++) {
      const a = t[i];
      if (a === '-C') { const p = t[++i]; if (p == null) return { unknown: true }; dir = dir && path.resolve(dir, expand(p)); continue; }
      if (a == null) return null;
      if (GIT_VALUED.has(a)) { i++; continue; }
      if (a.startsWith('-')) continue;
      break;
    }
    if (t[i] !== 'merge') return null;
    const rest = t.slice(i + 1);
    if (rest.some(a => ['--abort', '--continue', '--quit', '--skip'].includes(a))) return null;
    const refs = [];
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k];
      if (a == null) return { unknown: true, dir };
      if (a === '--') { refs.push(...rest.slice(k + 1)); break; }
      if (MERGE_VALUED.has(a)) { k++; continue; }
      if (a.startsWith('-') && a !== '-') continue;
      refs.push(a === '-' ? '@{-1}' : a);
    }
    if (refs.some(r => r == null)) return { unknown: true, dir };
    return { dir, kind: 'git', refs: refs.length ? refs : ['@{upstream}'] };
  }
  if (name === 'gh') {
    if (t[0] !== 'pr' || t[1] !== 'merge') return null;
    const rest = t.slice(2);
    let target = null, matchHead = null;
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k];
      if (a == null) return { unknown: true, dir };
      if (a === '--match-head-commit') { matchHead = rest[++k]; continue; }
      if (a.startsWith('--match-head-commit=')) { matchHead = a.slice(20); continue; }
      if (GH_VALUED.has(a)) { k++; continue; }
      if (a.startsWith('-')) continue;
      target ??= a;
    }
    const pr = target && (/^#?(\d+)$/.exec(target)?.[1] || /\/pull\/(\d+)/.exec(target)?.[1]);
    return { dir, kind: 'gh', refs: matchHead ? [] : pr ? [] : [target || 'HEAD'], pr: pr ? Number(pr) : null, matchHead };
  }
  return null;
}

// The hook's answer for a Bash call: a deny naming the command that asks for a review, or null.
// split: src/guard.mjs's shell reader, passed in so this module loads nothing more of the guard.
export function gate(input, split) {
  const cmd = input?.tool_input?.command;
  const segs = typeof cmd === 'string' && split(cmd);
  if (!segs) return null;
  for (const { name, args, dir } of commands(segs, input.cwd || null)) {
    const m = name === 'git' || name === 'gh' ? mergeOf(name, args, dir) : null;
    if (!m?.dir) continue;
    const into = guarded(m.dir);
    if (!into) continue;
    const why = refusal(m, into, input.cwd);
    if (why) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } };
  }
  return null;
}

// Why this merge may not go ahead yet, or null when it may. cwd: where the agent's shell starts.
function refusal(m, into, cwd) {
  const rule = '(.dibs.json "reviewBeforeMerge")';
  if (m.unknown) return `dibs: merges into ${into.join(' or ')} here need another agent's approving review first ${rule}, `
    + 'and this one names what it merges with a $variable or $(...), so dibs can\'t tell whether it has one. Name the branch or commit as plain words and run it again.';
  const refs = m.refs.filter(r => REF.test(r));
  if (refs.length !== m.refs.length) return null;
  const out = git(m.dir, ['rev-parse', '--path-format=absolute', '--git-common-dir', ...refs.map(r => `${r}^{commit}`), '--symbolic-full-name', 'HEAD']);
  if (!out) return null;
  const [repo, ...rest] = out.split('\n');
  const shas = rest.slice(0, refs.length);
  const onto = (rest[refs.length] || '').replace(/^refs\/heads\//, '');
  // git merge goes into the branch checked out; gh pr merge into the pull request's base, which only
  // GitHub knows, so it's taken to be one that needs a review.
  if (m.kind === 'git' && !into.includes(onto)) return null;
  const target = into.includes(onto) ? onto : into[0];
  const list = readReviews();
  const head = `dibs: merges into ${target} here need another agent's approving review first ${rule}`;
  const repoFlag = cwd && path.resolve(m.dir) === path.resolve(cwd) ? '' : ` --repo ${word(m.dir)}`;
  const deny = (what, ref, s, extra = '') => {
    if (s.open) return `${head}, and ${what} is waiting for one: ${rid(s.open)}, asked of ${s.open.reviewer?.name || 'any agent'}. `
      + 'Its answer reaches you like any message; merge once it approves. Where it stands: dibs review list';
    const was = s.changes ? `${s.changes.verdictBy} asked for changes in ${rid(s.changes)}${s.changes.verdictNote ? ` ("${String(s.changes.verdictNote).slice(0, 200)}")` : ''}. Make them, commit, and ask again`
      : s.older ? `${rid(s.older)} approved it at ${short(s.older.head)}, and it has moved since. Ask again for what it is now` : 'Ask for one';
    return `${head}, and ${what} has none. ${was}:\n  dibs review request ${ref.startsWith('<') ? ref : word(ref)}${repoFlag}${extra} -m "what to look at"\n`
      + 'An agent that knows the area reviews it; its answer reaches you like any message. Merge once it approves.';
  };
  if (m.kind === 'gh' && m.pr != null) {
    const s = standing(list, { repo, pr: m.pr });
    return s.approved ? null : deny(`pull request #${m.pr}`, onto && !into.includes(onto) ? onto : '<its branch>', s, ` --pr ${m.pr}`);
  }
  if (m.kind === 'gh' && m.matchHead) {
    if (!/^[0-9a-f]{7,40}$/i.test(m.matchHead)) return null;
    const s = standing(list, { repo, sha: m.matchHead.toLowerCase() });
    return s.approved ? null : deny(short(m.matchHead), m.matchHead, s);
  }
  for (let k = 0; k < refs.length; k++) {
    const name = refs[k] === 'HEAD' ? onto : refs[k];
    const branch = /^[\w./-]+$/.test(name || '') && !/^[0-9a-f]{7,40}$/.test(name) ? name : null;
    const s = standing(list, { repo, sha: shas[k], branch });
    if (!s.approved) return deny(`${branch || refs[k]} at ${short(shas[k])}`, name || refs[k], s);
  }
  return null;
}
