// The disk report (dibs disk): the biggest users of this machine's disk, dibs's
// or not, each with what it is, who made it when dibs knows, when it was last
// used, whether it's safe to delete and the command a person would use. dibs
// itself deletes none of it (the rules in src/diskuse.mjs and src/diskwarn.mjs
// stand); it names it, so agents stop hunting by hand.
//
// On 2026-11-28 dibs's cleaner freed 0 bytes while the space sat in simulators,
// agents' worktrees, swap, DerivedData and Claude Code's temp folders, none of
// which dibs named. The person's du also counted 27 GB in
// ~/Library/Developer/CoreDevice, but DeviceFS in there is a mount of the
// connected iPhones' own storage, not this disk, and a du into it walks the
// phone (it ran past 20 s). So every du here stays on one file system (-x).
//
// Measuring is bounded: du on a known list of places, each capped, all within
// TOTAL_CAP, and kept in diskreport.json for FRESH. The hook never measures;
// the notices and the alert only read the last report.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { HOME } from './config.mjs';
import { claudeTmp } from './files.mjs';
import { sessionFiles, makeAlive } from './proc.mjs';
import { TRAIL, TRAIL_OLDER } from './trailnote.mjs';
import { gb, now } from './util.mjs';

const FILE = path.join(HOME, 'diskreport.json');
// A report younger than this is shown as it is: du over 100 GB of simulators takes a minute.
export const FRESH = 10 * 6e4;
// The notices and the alert name a report up to this old; older, the disk has moved on.
const HINT_FRESH = 3 * FRESH;
// One place's du gets this long; what it hasn't finished counts as not measured.
const DU_CAP = 30e3;
// The whole report gets this long, so dibs disk answers within a minute even on a slow disk.
// DIBS_DISK_CAP shortens it in tests.
const TOTAL_CAP = Number(process.env.DIBS_DISK_CAP) || 60e3;
const AT_ONCE = 4;
// A worktree with no git activity this long, its branch already in main, is likely done with.
const STALE = 3 * 864e5;
const GIT_CAP = 10e3;
// What a gigabyte is to the cutoffs below. DIBS_DISK_GB stands in for it in tests, as in src/diskuse.mjs.
const UNIT = Number(process.env.DIBS_DISK_GB) || 1024 ** 3;
// Smaller than this doesn't make the list: deleting it wouldn't get anyone's job started.
const SHOW_MIN = UNIT / 10;
const ROWS = 15, TOP = 3;

// Sizes as a person reads them: 340 MB, not 0.3 GB.
const GB = b => (b >= 1024 ** 3 ? gb(b).replace(/G$/, ' GB') : b >= 1024 ** 2 ? `${Math.round(b / 1024 ** 2)} MB` : `${Math.round(b / 1024)} KB`);
const home = () => os.homedir();
const tilde = p => (p === home() || p.startsWith(home() + '/') ? '~' + p.slice(home().length) : p);
const quote = p => (/^[\w@%+=:,./~-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);
const shown = p => (/[\s'"]/.test(p) ? quote(p) : tilde(p));
// How long ago, as a person says it about a folder: 12 min, 5 hours, 4 days.
const span = ms => (ms < 36e5 ? `${Math.max(1, Math.round(ms / 6e4))} min` : ms < 2 * 864e5 ? `${Math.round(ms / 36e5)} hours` : `${Math.round(ms / 864e5)} days`);
const ago = ms => (ms < 6e4 ? 'just now' : `${span(ms)} ago`);
const real = p => { try { return fs.realpathSync(p); } catch { return null; } };
const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/');

// The places that fill a disk, with what each is and how a person frees it. safe: yes (it rebuilds or
// comes back on its own), ask (someone's work may be in it), no (not files anyone should delete).
// DIBS_DISK_PLACES ([{ path, name, what, safe, why, cmd }]) stands in for them in tests.
function places() {
  if (process.env.DIBS_DISK_PLACES) return JSON.parse(process.env.DIBS_DISK_PLACES);
  const h = home(), dev = path.join(h, 'Library/Developer');
  const common = [
    { path: path.join(h, '.npm/_cacache'), name: 'npm cache', what: "npm's download cache", safe: 'yes', why: 'npm downloads again what it needs', cmd: 'npm cache clean --force' },
    { path: path.join(HOME, 'work'), name: "dibs's job copies", what: "dibs's copies of other machines' jobs", safe: 'yes', why: 'dibs deletes each when its job ends; what is left is from jobs that crashed', cmd: `rm -rf ${tilde(path.join(HOME, 'work'))}/*`, who: 'dibs' },
  ];
  if (process.platform !== 'darwin') return [...common,
    { path: path.join(h, '.cache'), name: 'caches', what: "programs' caches", safe: 'yes', why: 'each program makes its own again', cmd: 'rm -rf ~/.cache/<the program>' }];
  return [...common,
    { path: path.join(dev, 'CoreSimulator/Devices'), name: 'simulators', what: 'every simulator, with its installed apps and their data', safe: 'ask', why: 'each simulator keeps its apps and data; ones no installed Xcode can run are always safe', cmd: 'xcrun simctl delete unavailable' },
    { path: path.join(dev, 'CoreSimulator/Caches'), name: 'simulator caches', what: "the simulators' shared caches", safe: 'yes', why: 'they rebuild when a simulator next boots', cmd: 'rm -rf ~/Library/Developer/CoreSimulator/Caches/*' },
    { path: path.join(dev, 'XCTestDevices'), name: 'test run simulators', what: 'simulators xcodebuild cloned for parallel test runs', safe: 'yes', why: 'the next parallel test run clones them again; not while one runs', cmd: 'rm -rf ~/Library/Developer/XCTestDevices/*' },
    { path: path.join(dev, 'Xcode/UserData/Previews'), name: 'SwiftUI preview simulators', what: "the simulators Xcode's previews run in", safe: 'yes', why: 'Xcode makes them again for the next preview', cmd: 'xcrun simctl --set previews delete all' },
    { path: path.join(dev, 'Xcode/DerivedData'), name: 'DerivedData', what: 'Xcode build output', safe: 'yes', why: 'Xcode builds it again (the first build after is slower); dibs already clears folders unused for a day', cmd: 'rm -rf ~/Library/Developer/Xcode/DerivedData/*' },
    { path: path.join(dev, 'Xcode/iOS DeviceSupport'), name: 'iOS DeviceSupport', what: 'debug symbols Xcode copied from iPhones', safe: 'yes', why: 'Xcode copies them again when a phone on that iOS version connects', cmd: "rm -rf ~/Library/Developer/Xcode/'iOS DeviceSupport'/*" },
    { path: path.join(dev, 'Xcode/Archives'), name: 'Xcode archives', what: 'app builds archived for TestFlight and the App Store', safe: 'ask', why: "they're what reads crash reports from those builds; delete old ones in Xcode's Organizer", cmd: null },
    { path: path.join(dev, 'CoreDevice'), name: 'CoreDevice', what: "Xcode's files for connected iPhones and iPads (DeviceFS in it is the phones' own storage, not this disk, and isn't counted)", safe: 'ask', why: 'only what is outside DeviceFS is on this disk', cmd: null },
    { path: path.join(h, 'Library/Caches'), name: 'app caches', what: "apps' caches, Homebrew's among them", safe: 'yes', why: 'each app makes its own again; quit it first', cmd: 'brew cleanup -s, or rm -rf ~/Library/Caches/<the app>' },
    { path: path.join(h, '.cache'), name: 'tool caches', what: "command line tools' caches", safe: 'yes', why: 'each tool makes its own again', cmd: 'rm -rf ~/.cache/<the tool>' },
    { path: path.join(h, '.Trash'), name: 'the Trash', what: 'files already deleted, waiting in the Trash', safe: 'yes', why: 'they were deleted on purpose', cmd: 'empty the Trash in Finder' },
  ];
}

// Folders whose repositories' worktrees are listed: their own folders and one level in.
// DIBS_DISK_ROOTS (a JSON list) stands in for the home folder in tests.
const roots = () => (process.env.DIBS_DISK_ROOTS ? JSON.parse(process.env.DIBS_DISK_ROOTS) : [home()]);

const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; } };
function write(x) {
  const tmp = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(x));
  fs.renameSync(tmp, FILE);
}

// { path: bytes } for each folder, each du on one file system, AT_ONCE at a time, none past
// DU_CAP or the deadline. A folder not finished in time is left out.
async function sizes(dirs, deadline) {
  const out = {}, todo = [...dirs];
  const one = dir => new Promise(resolve => {
    const left = Math.min(DU_CAP, deadline - Date.now());
    if (left <= 0) return resolve();
    execFile('du', ['-sxk', dir], { timeout: left, maxBuffer: 1 << 20 }, (e, stdout) => {
      const m = !e && /^(\d+)\t/.exec(String(stdout || ''));
      if (m) out[dir] = +m[1] * 1024;
      resolve();
    });
  });
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (todo.length) await one(todo.shift()); }));
  return out;
}

const git = (args, cap = GIT_CAP) => new Promise(resolve =>
  execFile('git', args, { timeout: cap, maxBuffer: 1 << 20 }, (e, stdout) => resolve({ ok: !e, code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: String(stdout || '') })));

// A worktree's own git folder, from its .git file, or null when p isn't a worktree.
function gitdirOf(p) {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(p, '.git'), 'utf8'));
    return m ? path.resolve(p, m[1].trim()) : null;
  } catch { return null; }
}

// Every git worktree (from git worktree add) of the repositories in roots(), and worktrees
// sitting there themselves, outside Claude Code's temp folders (each session's own, counted there).
// Read from git's files: no git process.
export function worktrees() {
  const found = new Map();
  const tmp = claudeTmp().map(real).filter(Boolean);
  const add = (wt, gd) => {
    const p = real(wt);
    if (!p || found.has(p) || tmp.some(r => inside(p, r))) return;
    let cd = gd;
    try { cd = path.resolve(gd, fs.readFileSync(path.join(gd, 'commondir'), 'utf8').trim()); } catch {}
    const repo = path.basename(cd) === '.git' ? path.dirname(cd) : cd;
    let branch = null;
    try { branch = /^ref: refs\/heads\/(.+)/.exec(fs.readFileSync(path.join(gd, 'HEAD'), 'utf8').trim())?.[1] || null; } catch {}
    // Last git activity: a checkout, commit or status refresh touches one of these.
    const times = ['index', 'HEAD', 'logs/HEAD'].map(f => { try { return fs.statSync(path.join(gd, f)).mtimeMs; } catch { return 0; } });
    let made = null;
    try { made = fs.statSync(gd).birthtimeMs || null; } catch {}
    found.set(p, { path: p, gd, repo, branch, usedAt: Math.max(...times) || null, made });
  };
  for (const root of roots()) {
    let list = [];
    try { list = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of [{ name: '.', isDirectory: () => true }, ...list]) {
      if (!e.isDirectory() || (e.name.startsWith('.') && e.name !== '.')) continue;
      const dir = path.join(root, e.name);
      let gst;
      try { gst = fs.statSync(path.join(dir, '.git')); } catch { continue; }
      if (gst.isFile()) { const gd = gitdirOf(dir); if (gd && path.basename(path.dirname(gd)) === 'worktrees') add(dir, gd); continue; }
      let wts = [];
      try { wts = fs.readdirSync(path.join(dir, '.git', 'worktrees')); } catch {}
      for (const w of wts) {
        const gd = path.join(dir, '.git', 'worktrees', w);
        try { add(path.dirname(fs.readFileSync(path.join(gd, 'gitdir'), 'utf8').trim()), gd); } catch {}
      }
    }
  }
  return [...found.values()];
}

// Who made or used each worktree, from what dibs saw: the folders agents marked (dibs disk add), the
// trail's notes of commits and pushes made there (src/trailnote.mjs), and running sessions and jobs in it.
function witnesses(wts) {
  const by = new Map(wts.map(w => [w.path, { first: null, last: null, marked: null, inUse: null }]));
  const at = p => { for (const [k, v] of by) if (inside(p, k)) return v; return null; };
  try {
    for (const x of JSON.parse(fs.readFileSync(path.join(HOME, 'disposable.json'), 'utf8')).dirs || []) {
      const v = by.get(x.path);
      if (v) v.marked = x.who;
    }
  } catch {}
  for (const f of [TRAIL_OLDER, TRAIL]) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      let n;
      try { n = JSON.parse(line); } catch { continue; }
      const v = n.dir && n.who && by.get(real(n.dir) || n.dir);
      if (!v) continue;
      v.first ||= { who: n.who, at: n.at };
      v.last = { who: n.who, at: n.at };
    }
  }
  const files = sessionFiles();
  const up = makeAlive(files.map(f => f.pid));
  for (const s of files) {
    const v = s.cwd && up(s.pid) && at(real(s.cwd) || s.cwd);
    if (v) v.inUse ||= s.name || `session ${s.sessionId.slice(0, 8)}`;
  }
  try {
    const st = JSON.parse(fs.readFileSync(path.join(HOME, 'state.json'), 'utf8'));
    for (const l of [...(st.leases || []), ...(st.queue || [])]) {
      const v = l.cwd && at(real(l.cwd) || l.cwd);
      if (v) v.inUse ||= `${l.who}'s dibs job #${l.id}`;
    }
  } catch {}
  return by;
}

// Whether a worktree's branch is all in main (or master) and nothing in it is uncommitted.
// Asked only of worktrees untouched for STALE, so a report runs a few git calls, not one per worktree.
async function merged(w) {
  if (!w.branch) return null;
  let main = null;
  for (const b of ['main', 'master']) if ((await git(['-C', w.repo, 'rev-parse', '--verify', '-q', `refs/heads/${b}`])).ok) { main = b; break; }
  if (!main || main === w.branch) return null;
  const anc = await git(['-C', w.repo, 'merge-base', '--is-ancestor', `refs/heads/${w.branch}`, `refs/heads/${main}`]);
  if (!anc.ok) return anc.code === 1 ? { main, merged: false } : null;
  const st = await git(['-C', w.path, 'status', '--porcelain']);
  return { main, merged: true, dirty: !st.ok || st.out.trim() !== '' };
}

// A worktree as a row: whose, when, and whether it can go.
async function worktreeRow(w, bytes, seen, t) {
  const repo = tilde(w.repo), name = tilde(w.path);
  const who = seen.marked || seen.first?.who || null;
  const used = Math.max(w.usedAt || 0, seen.last?.at || 0) || null;
  const row = { kind: 'worktree', path: w.path, bytes, name, what: `git worktree of ${repo}${w.branch ? ` on branch ${w.branch}` : ''}`,
    who, whoFrom: seen.marked ? 'marked' : seen.first ? 'trail' : null, made: w.made, usedAt: used, repo: w.repo, branch: w.branch };
  const cmd = `git -C ${shown(w.repo)} worktree remove ${shown(w.path)}`;
  if (seen.inUse) return { ...row, safe: 'no', why: `in use now by ${seen.inUse}` };
  const m = used && t - used >= STALE ? await merged(w) : null;
  if (m?.merged && !m.dirty) return { ...row, safe: 'likely', why: `its branch is all in ${m.main}, nothing is uncommitted, and nobody has touched it in ${span(t - used)}`, cmd, likely: true };
  const open = m?.merged ? `its branch is in ${m.main} but it has uncommitted changes` : m ? `its branch has commits ${m.main} doesn't` : null;
  return { ...row, safe: 'ask', why: `${open ? `${open}; ` : ''}ask ${who || 'whoever made it'} first`, cmd };
}

// One report: the places, the agents' scratch folders, swap and the worktrees, biggest first.
export async function measure(m = {}, t = now()) {
  const deadline = Date.now() + TOTAL_CAP;
  const ps = places().map(p => ({ ...p, path: real(p.path) || p.path })).filter(p => fs.existsSync(p.path));
  const tmp = [...new Set(claudeTmp().map(real).filter(Boolean))];
  const wts = worktrees();
  const all = [...ps.map(p => p.path), ...tmp, ...wts.map(w => w.path)];
  const size = await sizes(all, deadline);
  const rows = [];
  for (const p of ps) if (size[p.path] != null)
    rows.push({ kind: 'place', path: p.path, bytes: size[p.path], name: p.name || tilde(p.path), what: p.what || null, who: p.who || null, safe: p.safe || 'ask', why: p.why || null, cmd: p.cmd || null });
  for (const r of tmp) if (size[r] != null)
    rows.push({ kind: 'scratch', path: r, bytes: size[r], name: "agents' scratch folders", what: "Claude Code's temp folder: each agent session's scratch files", who: 'agent sessions (each below)', safe: 'no', why: 'only the session that made each folder deletes in it; ask that agent', cmd: null });
  if (m.swapUsed) rows.push({ kind: 'swap', path: null, bytes: m.swapUsed, name: 'swap', what: 'memory written out to disk', safe: 'no', why: "it isn't files: it shrinks as apps holding memory close, or at a restart", cmd: null });
  const seen = witnesses(wts);
  for (const w of wts) if (size[w.path] != null) rows.push(await worktreeRow(w, size[w.path], seen.get(w.path), t));
  const missed = all.filter(p => size[p] == null).length;
  const list = rows.filter(r => r.bytes >= SHOW_MIN).sort((a, b) => b.bytes - a.bytes);
  return { at: t, rows: list.slice(0, ROWS), likely: list.filter(r => r.likely).map(r => r.path), missed, ms: TOTAL_CAP - Math.max(0, deadline - Date.now()) };
}

// The last report, measured again when older than fresh.
export async function report(m, { fresh = FRESH } = {}) {
  const x = read();
  if (x && now() - x.at < fresh) return x;
  const y = await measure(m);
  try { write(y); } catch {}
  return y;
}

// One pass, from the throttle watcher: under ZONE floors, a report every FRESH, so the notices and
// the alert can name the biggest. Never throws.
const ZONE = 2;
let busy = false, tried = 0;
export async function reportOnce(floor, m) {
  if (busy || !floor || m.diskFree == null || m.diskFree >= ZONE * floor) return;
  // Tried within FRESH: on a full disk the report can't be saved, and must not du again every pass.
  if (Date.now() - tried < FRESH) return;
  busy = true;
  tried = Date.now();
  try { await report(m); } catch {} finally { busy = false; }
}

// For the low disk notices and the disk alert: the three biggest, as words to add, or ''.
export function reportHint(t = now()) {
  const x = read();
  if (!x || t - x.at >= HINT_FRESH) return '';
  const top = x.rows.slice(0, TOP);
  if (!top.length) return '';
  const can = r => (r.safe === 'yes' ? ', can go' : r.safe === 'likely' ? ', likely done with' : '');
  return `. Biggest on this machine: ${top.map(r => `${r.kind === 'worktree' ? `worktree ${r.name}` : r.name} ${GB(r.bytes)}${can(r)}`).join('; ')}. dibs disk says who made each and how to free it`;
}

const SAFE = { yes: 'safe to delete', likely: 'likely removable', ask: 'ask first', no: 'keep' };

// The report as lines for dibs disk.
export function lines(x, { dim = s => s, bold = s => s } = {}, t = now()) {
  const out = [bold('Biggest on this machine') + dim(` (measured ${ago(t - x.at)}; dibs deletes none of these)`)];
  if (!x.rows.length) out.push('  Nothing dibs knows to look at holds more than a few megabytes.');
  const w = Math.max(...x.rows.map(r => GB(r.bytes).length), 0);
  for (const r of x.rows) {
    out.push(`  ${GB(r.bytes).padStart(w)}  ${r.name}${r.path && tilde(r.path) !== r.name ? dim(`  ${tilde(r.path)}`) : ''}`);
    const pad = ' '.repeat(w + 4);
    const about = [r.what, r.kind === 'worktree' && r.made && `made ${ago(t - r.made)}`,
      r.who && (r.whoFrom === 'marked' ? `marked by ${r.who} (dibs disk add)` : r.whoFrom === 'trail' ? `first commit there by ${r.who}` : `made by ${r.who}`),
      r.usedAt && `last used ${ago(t - r.usedAt)}`].filter(Boolean).join(', ');
    if (about) out.push(dim(pad + about));
    out.push(pad + `${SAFE[r.safe] || r.safe}${r.why ? `: ${r.why}` : ''}`);
    if (r.cmd) out.push(pad + dim('$ ') + r.cmd);
  }
  if (x.likely?.length) out.push('', `Likely removable worktrees (merged, nothing uncommitted, untouched for days): ${x.likely.map(tilde).join(', ')}. dibs never removes them.`);
  if (x.missed) out.push(dim(`${x.missed} folder${x.missed === 1 ? '' : 's'} took too long to measure and ${x.missed === 1 ? "isn't" : "aren't"} listed.`));
  return out;
}
