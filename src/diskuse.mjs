// Who uses the disk, agent session by agent session, and the folders an agent
// said dibs may delete once its session ends (dibs disk add).
//
// While free disk is under ZONE floors, the throttle watcher measures each
// session's scratch folder in Claude Code's temp folder and the folders it
// marked disposable, every USE_EVERY, keeps the reading in diskuse.json, and
// tells a session's agent when it fills more than its share or grows fast. On
// 2026-11-26 eight agents' jobs sat for hours under the 5 GB floor while one
// agent's scratch folder grew 2.6 GB in 5 minutes, and that agent heard nothing
// until the disk was already under.
//
// The folders are dibs's only deletes outside its own copies and the caches
// that rebuild themselves (src/diskwarn.mjs): each was named by the session
// that made it, is deleted only once every session that named it has ended
// (END_GRACE later, so a resumed session finds it), and only if it is still
// the same folder (device and inode) and still passes refusal(). Never in
// Claude Code's temp folders, a home folder's own, or a repository's checkout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { HOME, paths, loadConfig, machine } from './config.mjs';
import { claudeTmp, takeAgent, talkKey } from './files.mjs';
import { identity, makeAlive, sessionFiles } from './proc.mjs';
import { sessionFolders, ownerOf } from './hogs.mjs';
import { underLock, commit } from './lock.mjs';
import { logChange } from './owner.mjs';
import { event } from './events.mjs';
import { bold, dim, columns } from './style.mjs';
import { gb, bytes, now, die, fakeFull, dur, SCHEMA } from './util.mjs';
import { readJSON } from './durable.mjs';

const FILE = path.join(HOME, 'disposable.json');
const LOCK = path.join(HOME, 'disposable.lock');
// The last reading and whom it told: written by the watcher, or by dibs disk when that's stale.
const USE = path.join(HOME, 'diskuse.json');
const LOG = path.join(HOME, 'cool.log');
// Writes take milliseconds: a live holder past this is stuck on something else.
const LOCK_WAIT = 15e3;
// How often sessions are measured: 2026-11-26's 2.6 GB took 5 minutes.
const USE_EVERY = 5 * 6e4;
// Measured only while free disk is under this many floors (20 GB stock): with more free, nobody's share matters yet.
const ZONE = 4;
// What a gigabyte is to the thresholds below. DIBS_DISK_GB stands in for it in tests, whose folders are small.
const UNIT = Number(process.env.DIBS_DISK_GB) || 1024 ** 3;
// A share is never smaller than this: under it, deleting wouldn't get anyone's job started.
const SHARE_MIN = UNIT;
// Growing this much between two readings is fast: an hour of it empties a Mac with 12 GB free.
const FAST = UNIT;
const FAST_AGAIN = 30 * 6e4;
// A session that ended may be resumed (claude --resume): its folders wait this long first.
const END_GRACE = 30 * 6e4;
const DU_TIMEOUT = 120e3;
// The board of who uses what shows this many, and dibs disk lists this many deletions.
const ROWS = 12, KEEP_CLEARED = 20;
// Smaller than this is nobody's problem: it doesn't make the list.
const SHOW_MIN = UNIT / 20;

const GB = b => gb(b).replace(/G$/, ' GB');
const real = p => { try { return fs.realpathSync(p); } catch { return null; } };
const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
const table = rows => columns(rows).join('\n');
const tilde = p => (inside(p, os.homedir()) ? '~' + p.slice(os.homedir().length) : p);

// ---- the folders an agent marked disposable ----

function load() {
  let s = {};
  try { s = readJSON(FILE); } catch {}
  s.dirs ||= []; s.cleared ||= [];
  return s;
}
// quiet: the watcher's call, which throws instead of exiting: dibs never stops its watcher over a lock.
function locked(fn, quiet = false) {
  const r = underLock(LOCK, h => {
    const s = load();
    const before = JSON.stringify(s);
    const out = fn(s);
    if (JSON.stringify(s) !== before) commit(h, FILE, JSON.stringify(s, null, 1), { fake: () => fakeFull('state') });
    return out;
  }, { wait: LOCK_WAIT, files: [FILE] });
  if (!r && quiet) throw new Error(`${LOCK} stayed locked`);
  if (!r) die(`${LOCK} is held by a dibs that's still running, and stayed held for ${LOCK_WAIT / 1000}s. Nothing was changed: run the same command again.`, 75);
  return r.out;
}

// Folders that are home folders' own on macOS and Linux: never anyone's scratch.
const PERSONAL = new Set(['Desktop', 'Documents', 'Downloads', 'Movies', 'Music', 'Pictures', 'Public', 'Applications', 'Library', 'Videos', 'snap']);
// Where a disposable folder may be: the home folder, the temp folders, and the scratch volume (dibs setup scratch).
function roots() {
  const out = [os.homedir(), os.tmpdir(), '/tmp', '/private/tmp', '/var/tmp', process.env.DIBS_SCRATCH || '/Volumes/DibsScratch'];
  return [...new Set(out.map(real).filter(Boolean))];
}

// Why dibs won't delete folder p (a real path), or null when it may.
export function refusal(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return `${p} doesn't exist`; }
  if (!st.isDirectory()) return `${p} isn't a folder`;
  const home = real(os.homedir()) || os.homedir();
  if (roots().includes(p)) return `${p} is a whole ${p === home ? 'home' : 'temp'} folder`;
  if (!roots().some(r => inside(p, r))) return `${p} isn't inside your home folder, a temp folder or the scratch volume`;
  const dibs = real(HOME) || HOME;
  if (inside(p, dibs) || inside(dibs, p)) return `${p} is dibs's own folder`;
  for (const r of claudeTmp().map(real).filter(Boolean))
    if (inside(p, r) || inside(r, p)) return `${p} is in Claude Code's temp folder, where only its own session deletes`;
  if (path.dirname(p) === home && (PERSONAL.has(path.basename(p)) || path.basename(p).startsWith('.'))) return `${p} is one of your home folder's own`;
  const lib = path.join(home, 'Library'), derived = path.join(lib, 'Developer/Xcode/DerivedData');
  if (inside(p, lib) && !(inside(p, derived) && p !== derived)) return `${p} is in ~/Library, where only a project's own DerivedData folder may be`;
  try { if (fs.lstatSync(path.join(p, '.git')).isDirectory()) return `${p} is a git repository's own checkout, where its commits and stashes live (a worktree of it, from git worktree add, may be)`; } catch {}
  try { if (fs.statSync(path.dirname(p)).dev !== st.dev) return `${p} is a volume of its own`; } catch {}
  return null;
}

// Which sessions are still running: a registrant's own process (pid and start), or its Claude Code
// session under any pid, since a resumed session runs under a new one.
function liveness(xs) {
  const files = sessionFiles();
  const up = makeAlive([...xs.map(x => x.spid), ...files.map(f => f.pid)].filter(Boolean));
  const live = new Set(files.filter(f => up(f.pid)).map(f => f.sessionId));
  const alive = x => !!((x.spid && up(x.spid, x.sstart)) || (x.session && live.has(x.session)));
  alive.count = live.size;
  return alive;
}

function caller(args) {
  const id = identity();
  const session = process.env.CLAUDE_CODE_SESSION_ID || sessionFiles().find(f => f.pid === id.spid)?.sessionId || null;
  if (!session && !id.spid) return null;
  // Which subagent asked, as the hook saw it (src/files.mjs): its folders are its own.
  const by = session ? takeAgent('disk', [], talkKey('disk', args)) : null;
  return { session, spid: id.spid, sstart: id.sstart, who: id.who, agentId: by?.agentId || 'main' };
}

function add(args) {
  const dirs = args.slice(1).filter(a => !a.startsWith('-'));
  if (!dirs.length) die('which folder? dibs disk add <dir> [<dir>...]: folders your session made, which dibs may delete once your session ends');
  const me = caller(args);
  if (!me) die("dibs disk add ties each folder to the agent session that made it, and dibs can't find one here (it's for Claude Code, Codex and other agents' sessions). Nothing was added.");
  const found = [];
  for (const d of dirs) {
    const p = real(path.resolve(d));
    const why = p ? refusal(p) : `${path.resolve(d)} doesn't exist`;
    if (why) die(`${why}, so dibs won't delete it. Nothing was added.`);
    const st = fs.statSync(p);
    if (olderThan(st, me.sstart)) die(`${tilde(p)} was there before your session started, so it isn't yours to give away. Nothing was added.`);
    // Its birth time too: Linux hands a deleted folder's inode to the next one made, so on a CI runner
    // a folder deleted and made again under the same name read as the one marked (2026-12-06).
    found.push({ path: p, dev: st.dev, ino: st.ino, ...(st.birthtimeMs > 0 && { born: st.birthtimeMs }) });
  }
  locked(s => {
    for (const f of found) {
      s.dirs = s.dirs.filter(x => !(x.path === f.path && sameSession(x, me)));
      s.dirs.push({ ...f, session: me.session, spid: me.spid, sstart: me.sstart, who: me.who, agentId: me.agentId, at: now() });
    }
  });
  for (const f of found) console.log(`dibs deletes ${tilde(f.path)} ${END_GRACE / 6e4} minutes after your session ends. To keep it: dibs disk keep ${tilde(f.path)}`);
}
// A folder made before the session started isn't the session's (a folder of projects, each its
// own repo, passes refusal()). ps gives the start to the second, rounded down, so a folder made
// after it never reads older; the slack is for clocks. A file system that keeps no birth time
// (birthtimeMs 0) can't tell, and the other checks stand alone there.
const BORN_SLACK = 1000;
function olderThan(st, sstart) {
  const started = Date.parse(sstart || '');
  return st.birthtimeMs > 0 && Number.isFinite(started) && st.birthtimeMs < started - BORN_SLACK;
}
const sameSession = (x, me) => (x.session && x.session === me.session) || (!x.session && x.spid === me.spid);

function keep(args) {
  const dirs = args.slice(1).filter(a => !a.startsWith('-'));
  if (!dirs.length) die('which folder? dibs disk keep <dir>: dibs won\'t delete it after all');
  const me = caller(args);
  const want = dirs.map(d => real(path.resolve(d)) || path.resolve(d));
  const dropped = locked(s => {
    const out = s.dirs.filter(x => want.includes(x.path));
    s.dirs = s.dirs.filter(x => !want.includes(x.path));
    return out;
  });
  if (!dropped.length) die(`dibs wasn't going to delete ${andOr(want.map(tilde))}. The folders it will: dibs disk list`, 1);
  // Another agent's folder, kept: on the record, as any change to another agent's work is.
  const theirs = dropped.filter(x => !(me && sameSession(x, me)));
  if (theirs.length) logChange('disk keep', { paths: theirs.map(x => x.path), of: [...new Set(theirs.map(x => x.who))] });
  console.log(`dibs won't delete ${andOr([...new Set(dropped.map(x => tilde(x.path)))])}.`);
}
const andOr = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

function list(o) {
  const s = load();
  const alive = liveness(s.dirs);
  if (o.json) return console.log(JSON.stringify({ schema: SCHEMA, dirs: s.dirs.map(x => ({ ...x, live: alive(x) })), cleared: s.cleared }, null, 1));
  if (!s.dirs.length) console.log('No folders are waiting to be deleted. An agent marks its own: dibs disk add <dir>');
  else {
    console.log(bold('Deleted once their session ends'));
    console.log(table(s.dirs.map(x => [tilde(x.path), `${x.who}${x.agentId && x.agentId !== 'main' ? `/${x.agentId}` : ''}: `
      + (alive(x) ? 'its session is running' : x.endedAt ? `its session ended ${dur(now() - x.endedAt)} ago, deleted in ${dur(Math.max(0, x.endedAt + END_GRACE - now()))}` : 'its session ended, deleted soon')])));
  }
  if (s.cleared.length) {
    console.log('\n' + bold('Deleted'));
    console.log(table(s.cleared.slice(-5).reverse().map(x => [tilde(x.path), `${x.who}'s${x.bytes != null ? `, ${GB(x.bytes)}` : ''}, ${dur(now() - x.at)} ago`])));
  }
}

// The folders whose sessions have all ended (END_GRACE ago), deleted, and logged. Run by the
// watcher on every pass and by dibs disk. Returns what it deleted.
let reaping = false;
export async function reapDisposable(t = now()) {
  if (reaping || !fs.existsSync(FILE)) return [];
  reaping = true;
  try {
    let st = {};
    try { st = JSON.parse(fs.readFileSync(paths.state, 'utf8')); } catch {}
    // A job running or waiting in it keeps it until that ends: its files are in use.
    const used = [...(st.leases || []), ...(st.queue || [])].map(l => l.cwd && real(l.cwd)).filter(Boolean);
    const due = locked(s => {
      const alive = liveness(s.dirs);
      for (const x of s.dirs) {
        if (alive(x)) delete x.endedAt;
        else x.endedAt ??= t;
      }
      const ready = [...new Set(s.dirs.map(x => x.path))].filter(p => {
        const xs = s.dirs.filter(x => x.path === p);
        return xs.every(x => x.endedAt != null && t - x.endedAt >= END_GRACE) && !used.some(c => inside(c, p));
      });
      const out = ready.map(p => s.dirs.find(x => x.path === p));
      s.dirs = s.dirs.filter(x => !ready.includes(x.path));
      return out;
    }, true);
    const done = [];
    for (const x of due) {
      let now_;
      try { now_ = fs.lstatSync(x.path); } catch { continue; }   // gone already
      // Not the folder that was named (deleted and made again), or not one dibs may delete now: left alone.
      if (now_.dev !== x.dev || now_.ino !== x.ino || (x.born && now_.birthtimeMs > 0 && now_.birthtimeMs !== x.born) || refusal(x.path)) continue;
      const size = await du([x.path]);
      const gitdir = worktreeOf(x.path);
      try { await fs.promises.rm(x.path, { recursive: true, force: true }); }
      catch (e) { log(`couldn't delete ${x.path}, which ${x.who} marked disposable: ${e.message}`); continue; }
      if (gitdir) await new Promise(r => execFile('git', ['--git-dir', gitdir, 'worktree', 'prune'], { timeout: 30e3 }, () => r()));
      const freed = size[x.path] ?? null;
      done.push({ path: x.path, who: x.who, session: x.session, bytes: freed, at: now() });
      log(`deleted ${x.path}${freed != null ? ` (${GB(freed)})` : ''}, which ${x.who} marked disposable; its session ended ${dur(t - x.endedAt)} ago`);
      event({ kind: 'disposed', path: x.path, who: x.who, sessionId: x.session, bytes: freed });
    }
    if (done.length) locked(s => { s.cleared = [...s.cleared, ...done].slice(-KEEP_CLEARED); }, true);
    return done;
  } catch { return []; } finally { reaping = false; }
}
const log = line => { try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`); } catch {} };
// A worktree's repository (its .git file says where), so git forgets it once it's deleted.
function worktreeOf(p) {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(p, '.git'), 'utf8'));
    const wt = m && path.resolve(p, m[1].trim());
    return wt && path.basename(path.dirname(wt)) === 'worktrees' ? path.dirname(path.dirname(wt)) : null;
  } catch { return null; }
}

// ---- who uses what ----

// { path: bytes } from one du over them all. A folder du can't finish is left out.
function du(dirs) {
  return new Promise(resolve => {
    if (!dirs.length) return resolve({});
    execFile('du', ['-sk', ...dirs], { timeout: DU_TIMEOUT, maxBuffer: 1 << 22 }, (_, stdout) => {
      const out = {};
      for (const line of String(stdout || '').split('\n')) {
        const m = /^(\d+)\t(.+)$/.exec(line);
        if (m) out[m[2]] = +m[1] * 1024;
      }
      resolve(out);
    });
  });
}

const readUse = () => { try { return JSON.parse(fs.readFileSync(USE, 'utf8')); } catch { return null; } };
function writeUse(x) {
  const tmp = `${USE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(x));
  fs.renameSync(tmp, USE);
}

// One reading: a row per session with what it fills (its scratch folder, its disposable
// folders), what it grew since the last reading, and each live session's share.
export async function measure(cfg, m, was, t = now()) {
  const reg = load().dirs;
  const alive = liveness(reg);
  const folders = sessionFolders();
  // A disposable folder inside another one is counted once, in the outer.
  const own = [...new Set(reg.map(x => x.path))];
  const outer = own.filter(p => !own.some(q => q !== p && inside(p, q)));
  const size = await du([...folders, ...outer]);
  const live = new Set(sessionFiles().filter(f => alive({ session: f.sessionId })).map(f => f.sessionId));
  const rows = new Map();
  const row = k => rows.get(k) || rows.set(k, { key: k, session: null, who: null, live: false, bytes: 0, scratch: 0, dirs: [] }).get(k);
  for (const f of folders) {
    if (!size[f]) continue;
    const r = row(path.basename(f));
    Object.assign(r, { session: path.basename(f), folder: f, scratch: size[f], live: live.has(path.basename(f)) });
    r.bytes += size[f];
  }
  for (const p of outer) {
    if (size[p] == null) continue;
    const x = reg.find(y => y.path === p);
    const r = row(x.session || `pid ${x.spid}`);
    r.session ||= x.session; r.who ||= x.who;
    r.live ||= alive(x);
    r.dirs.push({ path: p, bytes: size[p] });
    r.bytes += size[p];
  }
  const names = new Map(sessionFiles().map(f => [f.sessionId, f.name]));
  for (const r of rows.values()) r.who ||= (r.session && names.get(r.session)) || (r.folder && ownerOf(r.folder, r.session, {}).who) || null;
  const recent = was?.at != null && t - was.at <= 3 * USE_EVERY;
  for (const r of rows.values()) {
    const prev = recent && was.rows?.find(y => y.key === r.key);
    if (prev) Object.assign(r, { grew: r.bytes - prev.bytes, ms: t - was.at });
  }
  const floor = bytes(cfg.minDisk || '0');
  const sessions = [...rows.values()].filter(r => r.live);
  // An even split of what's free above the floor and what the running sessions already fill,
  // among every running session (one that fills nothing still gets its part).
  const count = Math.max(1, new Set([...live, ...sessions.map(r => r.key)]).size);
  const room = Math.max(0, (m.diskFree ?? 0) - floor) + sessions.reduce((a, r) => a + r.bytes, 0);
  const share = cfg.diskShare != null ? bytes(cfg.diskShare) : Math.max(SHARE_MIN, room / count);
  const list = [...rows.values()].filter(r => r.bytes >= SHOW_MIN || r.grew >= FAST).sort((a, b) => b.bytes - a.bytes).slice(0, ROWS);
  return { at: t, free: m.diskFree ?? null, floor, share, sessions: count, rows: list };
}

// What a session's agent hears: what it fills, why that's too much, and what to do.
export function useNote(r, x) {
  const parts = [...(r.scratch ? [`its scratch folder ${GB(r.scratch)}`] : []), ...r.dirs.slice(0, 3).map(d => `${tilde(d.path)} ${GB(d.bytes)}`)].join(', ');
  const over = r.bytes > x.share;
  const fast = r.grew >= FAST ? `${over ? 'It' : "your session's disk use"} grew ${GB(r.grew)} in the last ${Math.max(1, Math.round(r.ms / 6e4))} min` : '';
  const lines = [];
  if (over) lines.push(`your session fills ${GB(r.bytes)} of disk (${parts}), over its share of ${GB(x.share)}: ${x.sessions} running ${x.sessions === 1 ? 'session shares' : 'sessions share'} what's free above the ${GB(x.floor)} dibs keeps free, and ${GB(x.free)} is free now`, ...(fast ? [fast] : []));
  else lines.push(`${fast}, to ${GB(r.bytes)} (${parts}). ${GB(x.free)} of disk is free, and dibs starts nothing new under ${GB(x.floor)}`);
  lines.push('Delete what you made and no longer need: merged worktrees (git worktree remove <path>), build output, node_modules you can install again. Only exact paths you made: other agents of your session may still use the rest');
  lines.push('Mark folders you make that dibs may delete once your session ends: dibs disk add <dir>');
  return lines.join('. ') + '.';
}

// Tell each running session over its share (once each time it goes over) or growing fast (at most
// every FAST_AGAIN). Over again is news only once the session itself changed: it freed down to
// UNDER of what it filled when told (then filled up again), it filled FAST more since, or a day
// passed. The share moves with free disk, and a session holding still at 1.2 GB crossed it back
// and forth and was told at 19:40 and again at 00:55 (2026-11-30); records from before kept no
// size, and count the share instead. Quiet: it comes with the agent's next tool call and never
// wakes a dibs listen, since nothing fails yet. Returns whom it told, to keep.
const UNDER = 0.75;
const OVER_AGAIN = 24 * 36e5;
async function tell(x, was, t) {
  const { notify } = await import('./talk.mjs');
  const told = {};
  for (const r of x.rows) {
    const k = { ...(was?.told?.[r.key] || {}) };
    if (!r.live) continue;
    const over = r.bytes > x.share;
    if (r.bytes < UNDER * (k.bytes ?? x.share) || r.bytes >= (k.bytes ?? Infinity) + FAST || t - (k.over ?? t) >= OVER_AGAIN) delete k.over;
    const say = (over && !k.over) || (r.grew >= FAST && !(t - (k.fast || 0) < FAST_AGAIN));
    if (say && notify({ sessionId: r.session, who: r.who }, `diskuse:${r.key}:${t}`, useNote(r, x), { quiet: true })) {
      if (over) Object.assign(k, { over: t, bytes: r.bytes });
      if (r.grew >= FAST) k.fast = t;
    }
    if (Object.keys(k).length) told[r.key] = k;
  }
  return told;
}

// One pass, from the throttle watcher: delete what's due, and measure and tell every USE_EVERY
// while free disk is under ZONE floors. Never throws.
let busy = false;
export async function useOnce(cfg, m, t = now()) {
  if (busy) return;
  busy = true;
  try {
    await reapDisposable(t);
    const floor = bytes(cfg.minDisk || '0');
    if (m.diskFree == null || !floor || m.diskFree >= ZONE * floor) return;
    const was = readUse();
    if (t - (was?.at || 0) < USE_EVERY) return;
    const x = await measure(cfg, m, was, t);
    writeUse({ ...x, told: await tell(x, was, t) });
  } catch {} finally { busy = false; }
}

// For the disk alert and a disk wait: who fills the most, as words to add, or ''.
export function useHint(t = now()) {
  const x = readUse();
  if (!x || t - x.at >= 3 * USE_EVERY) return '';
  const top = x.rows.filter(r => r.live && r.bytes >= SHARE_MIN).slice(0, 3);
  return top.length ? `. Filling the most: ${top.map(r => `${r.who || `session ${String(r.session || r.key).slice(0, 8)}`} ${GB(r.bytes)}`).join(', ')} (dibs disk)` : '';
}

// dibs disk [add|keep|list] [--json] [--fresh]
export async function disk(args) {
  const sub = args[0];
  if (sub === 'add') return add(args);
  if (sub === 'keep') return keep(args);
  if (sub === 'list') return list({ json: args.includes('--json') });
  if (sub && !sub.startsWith('-')) die(`dibs disk ${sub}? It's dibs disk (the biggest users and who fills what; --fresh measures again), dibs disk add <dir>, dibs disk keep <dir> or dibs disk list`);
  const cfg = loadConfig(), m = machine();
  await reapDisposable();
  let x = readUse();
  // A reading older than the watcher's pace is taken again: the watcher may be down, or the disk roomy.
  if (!x || now() - x.at > 2 * USE_EVERY) {
    x = { ...(await measure(cfg, m, x)), told: x?.told || {} };
    try { writeUse(x); } catch {}
  }
  // The biggest users on the machine, dibs's or not (src/diskreport.mjs): measured again when older than FRESH, or with --fresh.
  const rep = await import('./diskreport.mjs');
  const json = args.includes('--json'), again = args.includes('--fresh');
  if (!json && process.stderr.isTTY) process.stderr.write(dim('Measuring the biggest folders on this machine (a minute at most)...') + '\r');
  const big = await rep.report(m, { fresh: again ? 0 : rep.FRESH });
  if (!json && process.stderr.isTTY) process.stderr.write('\x1b[2K');
  if (json) return console.log(JSON.stringify({ schema: SCHEMA, ...x, rows: x.rows.map(r => ({ agent: r.who ?? null, ...r })), machine: big }, null, 1));
  console.log(`${GB(m.diskFree ?? x.free ?? 0)} of disk free; dibs starts nothing new under ${GB(x.floor)}. Each running session's share: ${GB(x.share)} (${x.sessions} running)`);
  console.log('\n' + rep.lines(big, { dim, bold }).join('\n') + '\n');
  console.log(bold('Agent sessions'));
  if (!x.rows.length) return console.log('No session fills more than a few megabytes.');
  console.log(table(x.rows.map(r => [r.who || `session ${String(r.session || r.key).slice(0, 8)}`,
    [GB(r.bytes), !r.live ? 'session ended' : r.bytes > x.share ? 'over its share' : '', r.grew >= FAST ? `grew ${GB(r.grew)} in ${Math.max(1, Math.round(r.ms / 6e4))} min` : ''].filter(Boolean).join(', '),
    dim([...(r.scratch ? [`scratch folder ${GB(r.scratch)}`] : []), ...r.dirs.map(d => `${tilde(d.path)} ${GB(d.bytes)}`)].join(', '))])));
  console.log(dim(`measured ${dur(now() - x.at)} ago. Folders dibs deletes when their session ends: dibs disk list`));
}
