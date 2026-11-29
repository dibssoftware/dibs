// The hook's half of the trail (src/trail.mjs). When an agent's Bash call looks like a milestone (a
// commit, a push, a merge, a tag, a GitHub release or pull request, an upload to App Store Connect,
// an npm publish), one line goes into trail.jsonl: who tried what, where, and where to look later to
// see whether it worked. The hook runs before the command, so it can't know that; src/trail.mjs
// checks afterwards, in the repo's reflogs and in the agent's own transcript.
//
// src/guard.mjs loads this only for a command its TRAIL_HINT matches, so every other Bash call pays
// for one regex. Appends only, no lock: a line this short goes down whole. Never the command itself
// (it can hold secrets): only the words that name what it did.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The same folder as config.mjs's HOME, worked out here because the hook loads no other module.
const DIBS_HOME = process.env.DIBS_HOME || path.join(os.homedir(), '.dibs');
export const TRAIL = path.join(DIBS_HOME, 'trail.jsonl');
export const TRAIL_OLDER = path.join(DIBS_HOME, 'trail.1.jsonl');
const SESSIONS = process.env.DIBS_SESSIONS || path.join(os.homedir(), '.claude', 'sessions');
// About 3,000 notes a file, two files kept: weeks of milestones, and reading stays quick.
const MAX_FILE = 1024 ** 2;
const WORD_MAX = 80;

const base = s => s.slice(s.lastIndexOf('/') + 1);
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
// Words that run the command after them, which is the one that counts.
const LEAD = new Set(['env', 'sudo', 'nice', 'nohup', 'time', 'command', 'exec', 'caffeinate', 'then', 'do', 'if', 'elif', 'else', '!']);
const word = s => String(s).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, WORD_MAX);
// A plist that sends the exported build to App Store Connect instead of leaving it on disk.
const UPLOADS = /<key>destination<\/key>\s*<string>upload<\/string>/;

// The words that matter in one simple command, after what only runs it.
function argvOf(seg) {
  const t = seg.filter(w => !w.redir).map(w => w.text);
  let i = 0;
  while (i < t.length && (ASSIGN.test(t[i]) || LEAD.has(t[i]) || t[i].startsWith('-') && i > 0 && LEAD.has(t[i - 1]))) i++;
  let argv = t.slice(i);
  if (base(argv[0] || '') === 'xcrun') argv = argv.slice(1);
  // dibs run <res> ... -- cmd: what it runs. dibs's own record covers the run; an upload inside
  // one is still noted, since only the transcript says it reached App Store Connect.
  if (['dibs', 'dibs.mjs'].includes(base(argv[0] || '')) && argv[1] === 'run') argv = argv.slice(argv.indexOf('--') + 1 || argv.length);
  return argv;
}

const nonFlags = (args, valued = []) => {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (valued.includes(args[i])) { i++; continue; }
    if (!args[i].startsWith('-')) out.push(args[i]);
  }
  return out;
};

// What one command is, as a milestone, or null. src is the whole Bash command (heredocs included).
export function milestone(argv, src, cwd) {
  const cmd = base(argv[0] || '');
  if (cmd === 'git') {
    let i = 1, dir = cwd;
    for (; argv[i]?.startsWith('-') || argv[i - 1] === '-C' || argv[i - 1] === '-c'; i++) if (argv[i - 1] === '-C') dir = path.resolve(cwd, argv[i]);
    const sub = argv[i], rest = argv.slice(i + 1);
    if (rest.includes('--dry-run') || rest.includes('-h') || rest.includes('--help')) return null;
    if (sub === 'commit') return { kind: 'commit', dir };
    if (sub === 'merge') {
      if (rest.some(a => ['--abort', '--quit'].includes(a))) return null;
      return { kind: 'merge', dir, ...(nonFlags(rest, ['-m', '-s', '-X', '-F'])[0] && { from: word(nonFlags(rest, ['-m', '-s', '-X', '-F'])[0]) }) };
    }
    if (sub === 'push') {
      if (rest.some(a => ['-n', '--delete', '-d'].includes(a))) return null;
      const [remote, ...refs] = nonFlags(rest, ['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
      return { kind: 'push', dir, ...(remote && { remote: word(remote) }), ...(refs.length && { refs: refs.slice(0, 4).map(word) }), ...(rest.includes('--tags') && { tags: true }) };
    }
    if (sub === 'tag') {
      if (rest.some(a => ['-d', '--delete', '-l', '--list', '-v', '--verify', '-n', '--contains', '--no-contains', '--points-at', '--merged', '--no-merged'].includes(a))) return null;
      const name = nonFlags(rest, ['-m', '--message', '-F', '--file', '-u', '--local-user', '--cleanup', '--sort', '--format'])[0];
      return name ? { kind: 'tag', dir, name: word(name) } : null;
    }
    return null;
  }
  if (cmd === 'gh') {
    if (argv[1] === 'release' && argv[2] === 'create') {
      const name = nonFlags(argv.slice(3), ['-t', '--title', '-n', '--notes', '-F', '--notes-file', '--target', '-R', '--repo', '--discussion-category', '--notes-start-tag'])[0];
      return { kind: 'release', dir: cwd, ...(name && { name: word(name) }) };
    }
    if (argv[1] === 'pr' && argv[2] === 'create') return { kind: 'pr', dir: cwd };
    if (argv[1] === 'pr' && argv[2] === 'merge') {
      const n = nonFlags(argv.slice(3), ['-b', '--body', '-F', '--body-file', '-t', '--subject', '-R', '--repo', '--match-head-commit', '-A', '--author-email'])[0];
      return { kind: 'prmerge', dir: cwd, ...(n && { name: word(n) }) };
    }
    return null;
  }
  // A build on its way to TestFlight or the App Store, by any of the usual tools.
  if (cmd === 'xcodebuild' && argv.includes('-exportArchive')) {
    const plist = argv[argv.indexOf('-exportOptionsPlist') + 1];
    let opts = '';
    if (plist && !plist.startsWith('/dev/')) { try { opts = fs.readFileSync(path.resolve(cwd, plist), 'utf8'); } catch {} }
    return UPLOADS.test(opts) || (plist?.startsWith('/dev/') && UPLOADS.test(src)) ? { kind: 'upload', dir: cwd } : null;
  }
  if ((cmd === 'altool' && argv.some(a => /^--upload-(app|package)$/.test(a))) || (cmd === 'asc' && (argv[1] === 'publish' || (argv[1] === 'builds' && argv[2] === 'upload')))
    || (cmd === 'fastlane' && argv.some(a => /^(pilot|deliver|upload_to_testflight|upload_to_app_store)$/.test(a))) || (cmd === 'eas' && argv[1] === 'submit'))
    return { kind: 'upload', dir: cwd };
  if (['npm', 'pnpm', 'yarn'].includes(cmd) && argv.slice(1).filter(a => !a.startsWith('-'))[0] === 'publish' && !argv.includes('--dry-run'))
    return { kind: 'publish', dir: cwd };
  return null;
}

// Where a branch points, from its file or packed-refs: the commit the next one in the reflog starts from.
function shaOf(cd, ref) {
  try { return fs.readFileSync(path.join(cd, ref), 'utf8').trim(); } catch {}
  try { return fs.readFileSync(path.join(cd, 'packed-refs'), 'utf8').split('\n').find(l => l.endsWith(` ${ref}`))?.split(' ')[0] || null; } catch { return null; }
}

// The repo a folder is in, from its .git, read straight from the files (no git process):
// the worktree's own git folder (its HEAD and reflog), the shared one (refs, remotes), the branch.
export function repoOf(dir) {
  for (let d = dir, i = 0; i < 40; i++, d = path.dirname(d)) {
    const g = path.join(d, '.git');
    let gd = null;
    try {
      if (fs.statSync(g).isFile()) gd = path.resolve(d, fs.readFileSync(g, 'utf8').match(/gitdir: (.+)/)[1].trim());
      else gd = g;
    } catch {}
    if (gd) {
      let cd = gd;
      try { cd = path.resolve(gd, fs.readFileSync(path.join(gd, 'commondir'), 'utf8').trim()); } catch {}
      let branch = null, head = null;
      try {
        const h = fs.readFileSync(path.join(gd, 'HEAD'), 'utf8').trim();
        branch = h.match(/^ref: refs\/heads\/(.+)/)?.[1] || null;
        head = branch ? shaOf(cd, `refs/heads/${branch}`) : /^[0-9a-f]{40,64}$/.test(h) ? h : null;
      } catch {}
      return { root: d, gd, cd, ...(branch && { branch }), ...(head && { head }) };
    }
    if (d === path.dirname(d)) break;
  }
  return null;
}

// The session's name, as Claude Code keeps it (src/proc.mjs sessionFiles), and its pid.
function sessionOf(sid) {
  let names = [];
  try { names = fs.readdirSync(SESSIONS).filter(n => /^\d+\.json$/.test(n)); } catch { return null; }
  for (const n of names) {
    let text = '';
    try { text = fs.readFileSync(path.join(SESSIONS, n), 'utf8'); } catch { continue; }
    if (!text.includes(`"${sid}"`)) continue;
    const name = text.match(/"name"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1] || null;
    return { name: name && JSON.parse(`"${name}"`), pid: Number(n.slice(0, -5)) };
  }
  return null;
}

// Where the transcript that will hold this call's result is, and how long it is now, so the
// look afterwards reads only what came after. A subagent's calls land in its own file.
function transcriptOf(input) {
  const main = typeof input.transcript_path === 'string' ? input.transcript_path : null;
  const sub = typeof input.agent_transcript_path === 'string' ? input.agent_transcript_path
    : main && input.agent_id ? path.join(main.replace(/\.jsonl$/, ''), 'subagents', `agent-${input.agent_id}.jsonl`) : null;
  for (const f of [sub, main]) {
    if (!f) continue;
    try { return { tx: f, txAt: fs.statSync(f).size }; } catch {}
  }
  return null;
}

// The hook's call: note each milestone in this Bash command. split is src/guard.mjs's.
export function note(input, split) {
  const src = input?.tool_input?.command;
  if (typeof src !== 'string' || typeof input.session_id !== 'string') return;
  const segs = split(src);
  if (!segs) return;
  let cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const found = [];
  for (const seg of segs) {
    if (seg.some(w => w.opaque && !w.redir)) continue;
    const argv = argvOf(seg);
    // cd for the commands after it (a cd inside ( ) ends with it, but agents rarely write that).
    if (base(argv[0] || '') === 'cd' && seg.depth === 0) { cwd = path.resolve(cwd, (argv[1] || os.homedir()).replace(/^~(?=\/|$)/, os.homedir())); continue; }
    const m = milestone(argv, src, cwd);
    if (m) found.push(m);
  }
  if (!found.length) return;
  const se = sessionOf(input.session_id);
  const tx = transcriptOf(input);
  const at = Date.now();
  append(found.map(({ dir, ...m }) => entry(input, se, tx, at, m, dir)));
}

// A door the guard let through under the person's yes (src/doors.mjs), with that yes: { door, what, yes, yesBy, dir }.
export function noteDoor(input, { dir, ...m }) {
  if (typeof input?.session_id !== 'string') return;
  append([entry(input, sessionOf(input.session_id), transcriptOf(input), Date.now(), { kind: 'door', ...m, what: word(m.what) }, dir)]);
}

function entry(input, se, tx, at, m, dir) {
  const repo = repoOf(dir);
  return JSON.stringify({
    at, sid: input.session_id, ...(input.agent_id && { agentId: String(input.agent_id) }), ...(input.agent_type && { label: word(input.agent_type) }),
    ...(se?.name ? { who: se.name } : se?.pid ? { who: `${path.basename(dir)}#${se.pid}` } : {}),
    ...m, dir: repo?.root || dir, ...(repo && { gd: repo.gd, cd: repo.cd, ...(repo.branch && { branch: repo.branch }), ...(repo.head && { head: repo.head }) }),
    // A tag that's there already isn't this command's.
    ...(m.kind === 'tag' && repo && shaOf(repo.cd, `refs/tags/${m.name}`) && { had: true }),
    ...(typeof input.tool_use_id === 'string' && { tool: input.tool_use_id }), ...tx,
  });
}

function append(lines) {
  fs.mkdirSync(DIBS_HOME, { recursive: true });
  fs.appendFileSync(TRAIL, lines.join('\n') + '\n');
  try { if (fs.statSync(TRAIL).size > MAX_FILE) fs.renameSync(TRAIL, TRAIL_OLDER); } catch {}
}
