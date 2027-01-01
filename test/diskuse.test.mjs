// Each agent session's share of the disk (src/diskuse.mjs): who fills what,
// its agent told when it goes over its share or grows fast, the folders a
// session marks disposable deleted once it ends and never anything else, and
// a small --disk taken at its word under the floor (src/schedule.mjs tinyDisk).
// From 2026-11-26: eight agents' jobs sat for hours under the 5 GB floor while
// one agent's scratch folder grew 2.6 GB in 5 minutes.
import nodeTest, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { HOME, G, MACHINE, tmp, sync, flat, posixFile } from './helpers.mjs';

const test = posixFile(nodeTest, "Claude Code's temp folder is claude-<uid>, and Windows has no uid: dibs finds no such folder there");

const base = fs.mkdtempSync(path.join(fs.realpathSync(path.dirname(HOME)), 'dibs-use-'));
const sessions = path.join(base, 'sessions');
fs.mkdirSync(sessions);
process.env.DIBS_CLAUDE_TMP = base;
process.env.DIBS_SESSIONS = sessions;
process.env.DIBS_HOG_PLACES = '{}';
process.env.DIBS_DISK_GB = String(100 * 1024);   // a test's folders are kilobytes: 100 KB stands for a gigabyte
const { useOnce, reapDisposable } = await import('../src/diskuse.mjs');
const { verdict } = await import('../src/schedule.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
after(() => fs.rmSync(base, { recursive: true, force: true }));

const KB = 1024, M = 1024 ** 2;
const root = path.join(base, `claude-${process.getuid?.() ?? 0}`, '-Users-x');
const shared = { DIBS_CLAUDE_TMP: base, DIBS_SESSIONS: sessions, DIBS_HOG_PLACES: '{}', DIBS_DISK_GB: process.env.DIBS_DISK_GB };
const notices = () => { try { return JSON.parse(fs.readFileSync(path.join(HOME, 'messages.json'), 'utf8')).messages.filter(m => String(m.once).startsWith('diskuse:')); } catch { return []; } };
// A Claude Code session as its record in ~/.claude/sessions says: running while pid is.
const session = (id, pid, name) => fs.writeFileSync(path.join(sessions, `${pid}.json`), JSON.stringify({ pid, sessionId: id, name }));
// A process that stands for a session until it's killed.
function standIn(t) {
  const p = spawn('sleep', ['300'], { stdio: 'ignore' });
  t.after(() => { try { p.kill('SIGKILL'); } catch {} });
  return p;
}
const gone = async p => { p.kill('SIGKILL'); await new Promise(r => (p.exitCode != null || p.signalCode ? r() : p.once('exit', r))); };
function fill(dir, bytes) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `f${Date.now()}${Math.random()}`), Buffer.alloc(bytes, 1));
}

test("an agent hears when its session fills more than its share, once each time it goes over, and when it grows fast; the person sees who fills what", async t => {
  const a = standIn(t), b = standIn(t);
  t.after(() => { for (const f of ['messages.json', 'diskuse.json']) fs.rmSync(path.join(HOME, f), { force: true }); fs.rmSync(root, { recursive: true, force: true }); for (const f of fs.readdirSync(sessions)) fs.rmSync(path.join(sessions, f)); });
  session('sess-big', a.pid, 'alex-d5');
  session('sess-small', b.pid, 'web-app');
  const big = path.join(root, 'sess-big', 'scratchpad');
  fill(big, 500 * KB);
  // An empty file: with blocks of 4 KB a 1 KB file and its folder read 8 KB on Linux, past the 5 KB
  // (0.05 "GB" here) a session needs to be listed.
  fill(path.join(root, 'sess-small'), 0);
  const cfg = { minDisk: '5G' };
  const m = { diskFree: 4.4 * G };
  const t0 = Date.now() - 40 * 6e4;

  await useOnce(cfg, { diskFree: 30 * G }, t0);
  assert.equal(notices().length, 0, 'with 30 GB free nobody is measured');
  await useOnce(cfg, m, t0);
  let sent = notices();
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.equal(sent[0].session, 'sess-big');
  // Two running sessions split the ~0.5 MB they fill: 0.26 MB each, and the big one fills 0.5 MB.
  assert.match(sent[0].text, /^your session fills 0\.0 GB of disk \(its scratch folder 0\.0 GB\), over its share of 0\.0 GB: 2 running sessions share what's free above the 5\.0 GB dibs keeps free, and 4\.4 GB is free now\. Delete what you made/);
  assert.match(sent[0].text, /dibs disk add <dir>\.$/);

  await useOnce(cfg, m, t0 + 5 * 6e4);
  assert.equal(notices().length, 1, 'still over, not growing: told once');

  fill(big, 200 * KB);
  await useOnce(cfg, m, t0 + 10 * 6e4);
  sent = notices();
  assert.equal(sent.length, 2, 'it grew a "gigabyte" in 5 minutes');
  assert.match(sent[1].text, /over its share .*\. It grew 0\.0 GB in the last 5 min\./);

  // Freed under its share, then over again: a new time over.
  fs.rmSync(big, { recursive: true, force: true });
  await useOnce(cfg, m, t0 + 15 * 6e4);
  assert.equal(notices().length, 2);
  fill(big, 600 * KB);
  await useOnce(cfg, m, t0 + 20 * 6e4);
  assert.equal(notices().length, 3, 'over again after being under');

  const shown = sync(HOME, ['disk'], { env: { ...shared, DIBS_FAKE_MACHINE: JSON.stringify({ ...MACHINE, diskFree: 4.4 * G }) } });
  assert.equal(shown.code, 0, shown.err);
  assert.match(flat(shown.out), /4\.4 GB of disk free; dibs starts nothing new under 5\.0 GB/);
  assert.match(flat(shown.out), /alex-d5 +0\.0 GB, over its share.*scratch folder 0\.0 GB/s);
  assert.doesNotMatch(shown.out, /web-app/, 'a few kilobytes are nobody\'s problem');
  const json = JSON.parse(sync(HOME, ['disk', '--json'], { env: shared }).out);
  assert.equal(json.rows[0].who, 'alex-d5');
  assert.ok(json.rows[0].bytes >= 600 * KB);
});

// The share moves with what every session fills, so a session at its line crossed it back and
// forth, and each crossing was a new notice. Back under means well under now.
test("a session hovering at its share hears once; its notices never wake a listening agent", async t => {
  const a = standIn(t), c = standIn(t);
  t.after(() => { for (const f of ['messages.json', 'diskuse.json']) fs.rmSync(path.join(HOME, f), { force: true }); fs.rmSync(root, { recursive: true, force: true }); for (const f of fs.readdirSync(sessions)) fs.rmSync(path.join(sessions, f)); });
  session('sess-big', a.pid, 'alex-d5');
  session('sess-other', c.pid, 'web-app');
  const big = path.join(root, 'sess-big', 'scratchpad'), other = path.join(root, 'sess-other', 'scratchpad');
  fill(other, 400 * KB);
  fill(big, 450 * KB);
  const cfg = { minDisk: '5G' }, m = { diskFree: 4.4 * G }, t0 = Date.now() - 40 * 6e4;
  const mine = () => notices().filter(n => n.session === 'sess-big');
  await useOnce(cfg, m, t0);
  assert.equal(mine().length, 1, 'over its share');
  assert.ok(notices().every(n => n.quiet), 'quiet: they come with the next tool call');
  // Just under the share (it moves with what both fill), then just over again.
  fs.rmSync(big, { recursive: true, force: true });
  fill(big, 390 * KB);
  await useOnce(cfg, m, t0 + 5 * 6e4);
  fill(big, 60 * KB);
  await useOnce(cfg, m, t0 + 10 * 6e4);
  assert.equal(mine().length, 1, 'never far under: still the same time over');
});

// 2026-11-30: a session holding still at 1.2 GB was told it was over its share at 19:40 and again at
// 00:55, as free disk rose and fell and moved the share under it.
test("a session holding still hears it's over its share once, however the share moves; again once it grew or a day later", async t => {
  const a = standIn(t);
  t.after(() => { for (const f of ['messages.json', 'diskuse.json']) fs.rmSync(path.join(HOME, f), { force: true }); fs.rmSync(root, { recursive: true, force: true }); for (const f of fs.readdirSync(sessions)) fs.rmSync(path.join(sessions, f)); });
  session('sess-still', a.pid, 'alex-40');
  const pad = path.join(root, 'sess-still', 'scratchpad');
  fill(pad, 450 * KB);
  const m = { diskFree: 4.4 * G }, t0 = Date.now() - 30 * 36e5;
  const at = share => ({ minDisk: '5G', diskShare: share * KB });
  await useOnce(at(400), m, t0);
  assert.equal(notices().length, 1, 'over its share');
  await useOnce(at(700), m, t0 + 5 * 6e4);
  await useOnce(at(400), m, t0 + 10 * 6e4);
  await useOnce(at(900), m, t0 + 15 * 6e4);
  await useOnce(at(400), m, t0 + 20 * 6e4);
  assert.equal(notices().length, 1, 'the share moved, the session did not: nothing new');
  fill(pad, 110 * KB);
  await useOnce(at(400), m, t0 + 3 * 36e5);
  assert.equal(notices().length, 2, 'it filled a "gigabyte" more since: told again');
  await useOnce(at(400), m, t0 + 3 * 36e5 + 10 * 6e4);
  assert.equal(notices().length, 2);
  await useOnce(at(400), m, t0 + 28 * 36e5);
  assert.equal(notices().length, 3, 'a day later, still over: told again');
});

// The live state, a session's record and a stand-in process, for dibs disk add from that session.
const from = (id, agent) => ({ agent, env: { ...shared, DIBS_NO_SESSION: undefined, CLAUDE_CODE_SESSION_ID: id } });

test("folders a session marked disposable are deleted once it has ended, and nothing else: not while it runs, not one made again since, not one a job runs in, not one another running session marked", async t => {
  const a = standIn(t), b = standIn(t);
  t.after(() => { for (const f of ['disposable.json', 'state.json']) fs.rmSync(path.join(HOME, f), { force: true }); for (const f of fs.readdirSync(sessions)) fs.rmSync(path.join(sessions, f)); });
  session('sess-a', a.pid, 'builder');
  session('sess-b', b.pid, 'other');
  const work = tmp(t, 'work');
  // A git worktree, as agents make them, which git forgets once it's deleted.
  const repo = path.join(work, 'repo');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  git('init', '-q'); git('-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
  git('worktree', 'add', '-q', path.join(work, 'wt'), '-b', 'topic');
  const dirs = { wt: path.join(work, 'wt'), out: path.join(work, 'out'), again: path.join(work, 'again'), busy: path.join(work, 'busy'), both: path.join(work, 'both') };
  for (const d of Object.values(dirs)) fill(d, 4 * KB);

  const added = sync(HOME, ['disk', 'add', ...Object.values(dirs)], from('sess-a', 'builder'));
  assert.equal(added.code, 0, added.err);
  assert.match(added.out, /dibs deletes .*\/out 30 minutes after your session ends\. To keep it: dibs disk keep/);
  assert.equal(sync(HOME, ['disk', 'add', dirs.both], from('sess-b', 'other')).code, 0);
  const list = sync(HOME, ['disk', 'list'], { env: shared });
  assert.match(flat(list.out), /builder: its session is running/);

  await reapDisposable(Date.now() + 60 * 6e4);
  assert.ok(Object.values(dirs).every(d => fs.existsSync(d)), 'its session still runs: nothing goes');

  // Made again under the same name: not the folder that was marked.
  fs.rmSync(dirs.again, { recursive: true });
  fill(dirs.again, 4 * KB);
  // A job of another agent's runs in this one.
  fs.writeFileSync(path.join(HOME, 'state.json'), JSON.stringify({ seq: 1, queue: [], leases: [{ id: 1, kind: 'run', res: ['test'], who: 'x', pid: process.pid, cwd: path.join(dirs.busy), start: Date.now() }] }));
  await gone(a);
  await reapDisposable(Date.now());
  assert.ok(fs.existsSync(dirs.out), 'within 30 minutes of the end it stays, in case the session is resumed');
  await reapDisposable(Date.now() + 31 * 6e4);
  assert.equal(fs.existsSync(dirs.out), false, 'deleted');
  assert.equal(fs.existsSync(dirs.wt), false, 'the worktree too');
  assert.doesNotMatch(git('worktree', 'list'), /\/wt /, 'and git forgot it');
  assert.match(git('branch'), /topic/, 'its branch and commits stay');
  assert.ok(fs.existsSync(dirs.again), 'made again since: left alone');
  assert.ok(fs.existsSync(dirs.busy), 'a job runs in it: left alone');
  assert.ok(fs.existsSync(dirs.both), 'another running session marked it too: left alone');
  assert.match(fs.readFileSync(path.join(HOME, 'cool.log'), 'utf8'), /deleted .*\/out .*which builder marked disposable; its session ended/);

  fs.rmSync(path.join(HOME, 'state.json'));
  await reapDisposable(Date.now() + 62 * 6e4);
  assert.equal(fs.existsSync(dirs.busy), false, 'the job ended: now it goes');
  assert.ok(fs.existsSync(dirs.both));
  await gone(b);
  await reapDisposable(Date.now() + 5 * 6e4);
  await reapDisposable(Date.now() + 40 * 6e4);
  assert.equal(fs.existsSync(dirs.both), false, 'both sessions ended');
  assert.match(sync(HOME, ['disk', 'list'], { env: shared }).out, /Deleted/);
});

test("dibs disk add refuses what dibs must never delete, and needs an agent session", t => {
  const a = standIn(t);
  t.after(() => { fs.rmSync(path.join(HOME, 'disposable.json'), { force: true }); for (const f of fs.readdirSync(sessions)) fs.rmSync(path.join(sessions, f)); });
  session('sess-r', a.pid, 'careful');
  const repo = tmp(t, 'repo');
  fs.mkdirSync(path.join(repo, '.git'));
  const scratch = path.join(root, 'sess-r', 'scratchpad', 'build');
  fs.mkdirSync(scratch, { recursive: true });
  for (const [dir, said] of [[repo, /is a git repository's own checkout/], [scratch, /is in Claude Code's temp folder/], [HOME, /is dibs's own folder/], [path.dirname(HOME), /a whole temp folder|is dibs's own folder/], ['/usr', /isn't inside your home folder, a temp folder or the scratch volume/]]) {
    const r = sync(HOME, ['disk', 'add', dir], from('sess-r'));
    assert.equal(r.code, 2, `${dir}: ${r.out}`);
    assert.match(r.err, said);
    assert.match(r.err, /so dibs won't delete it\. Nothing was added\./);
  }
  const loose = sync(HOME, ['disk', 'add', tmp(t, 'x')], { env: shared });
  assert.equal(loose.code, 2);
  assert.match(loose.err, /ties each folder to the agent session that made it/);
  assert.equal(fs.existsSync(path.join(HOME, 'disposable.json')), false);
});

// A folder the session didn't make isn't its to give away: a folder of projects, each a repo, would
// pass every other check, since the folder itself is no checkout.
test("dibs disk add refuses a folder made before the agent's session started, such as one that holds other projects", async t => {
  t.after(() => { fs.rmSync(path.join(HOME, 'disposable.json'), { force: true }); for (const f of fs.readdirSync(sessions)) fs.rmSync(path.join(sessions, f)); });
  const projects = tmp(t, 'projects');
  fs.mkdirSync(path.join(projects, 'app', '.git'), { recursive: true });
  // ps gives a process's start to the second: the folder must be older than that by a clear margin.
  await new Promise(r => setTimeout(r, 3100));
  const a = standIn(t);
  session('sess-old', a.pid, 'eager');
  const r = sync(HOME, ['disk', 'add', projects], from('sess-old'));
  assert.equal(r.code, 2, r.out);
  assert.match(r.err, /was there before your session started, so it isn't yours to give away\. Nothing was added\./);
  assert.equal(fs.existsSync(path.join(HOME, 'disposable.json')), false);
  const mine = tmp(t, 'mine');
  assert.equal(sync(HOME, ['disk', 'add', mine], from('sess-old')).code, 0, 'one it made since is fine');
});

// 2026-11-26: tests that write nothing read 136 MB "eaten" a run (others' writes, shared out
// among the runs measured then), and their --disk 50M was overruled at 4.4 GB free.
const T = Date.now();
const cfg = { ...DEFAULT_CONFIG, budget: '11G', cores: 10 };
function judge(s, me, m, hist) {
  const was = process.env.DIBS_FAKE_MACHINE;
  process.env.DIBS_FAKE_MACHINE = JSON.stringify({ ...MACHINE, memTotal: 16 * G, memFree: 67, cores: 10, swapGrowth: 0, diskDrain: 0, ...m });
  try { return verdict(s, me, cfg, hist, T); } finally { process.env.DIBS_FAKE_MACHINE = was; }
}
const ran = (key, ...mb) => mb.map((x, i) => ({ key, dur: 60e3, who: 'x', at: T - (mb.length - i) * 36e5, mem: 100 * M, ate: x * M }));

test('a small --disk starts a job under the floor even when runs read a little over it, but not when they ate a gigabyte', () => {
  const me = { id: 9, res: ['test'], who: 'me', mem: 2 * G, cpu: 1, disk: 50 * M, diskDeclared: true, pid: 1, enq: T, key: 'test|node --test', kind: 'run' };
  const other = { id: 1, kind: 'run', res: ['heavy'], who: 'o', mem: 1 * G, cpu: 1, start: T - 60e3, pid: 1, key: 'heavy|x' };
  const s = { leases: [other], queue: [me] };
  assert.equal(judge(s, me, { diskFree: 4.4 * G }, ran(me.key, 130, 136, 137)).ok, true, 'runs that read 136 MB');
  // Today the disk was falling too: a job that writes next to nothing can't make it fall faster.
  assert.equal(judge(s, me, { diskFree: 4.4 * G, diskDrain: 4 * G, drainRecent: 4 * G }, []).ok, true, 'a falling disk');
  const big = judge(s, me, { diskFree: 4.4 * G }, ran(me.key, 1500, 1800));
  assert.equal(big.rule, 'disk');
  assert.match(big.why, /--disk 50M isn't believed, because its last run of this command ate 1\.8 GB of free disk\. A run that eats under 1\.0 GB makes it count again/);
  const sim = { ...me, res: ['sim'], key: 'sim|ui.sh' };
  assert.equal(judge({ leases: [other], queue: [sim] }, sim, { diskFree: 4.4 * G }, ran(sim.key, 136)).ok, true, 'under 100 MB on any resource');
  assert.equal(judge({ leases: [other], queue: [sim] }, sim, { diskFree: 0.9 * G }, []).rule, 'disk', 'its 50 MB and the 1 GB always kept free');
});

test('dibs run --disk 50M starts at 4.4 GB free after runs of the same command read 136 MB each', async t => {
  const h = tmp(t);
  const { commandKey } = await import('../src/acquire.mjs');
  const cmd = ['echo', 'ran'];
  fs.writeFileSync(path.join(h, 'history.jsonl'), ran(`test|${commandKey(cmd)}`, 136, 137, 136).map(x => JSON.stringify(x)).join('\n') + '\n');
  const env = { DIBS_FAKE_MACHINE: JSON.stringify({ ...MACHINE, diskFree: 4.4 * G, diskTotal: 500 * G }) };
  const r = sync(h, ['run', 'test', '-m', 'write a big file to the scratch folder', '--disk', '50M', '--max-wait', '2s', '--', ...cmd], { env });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'ran\n');
  const held = sync(h, ['run', 'test', '-m', 'write a big file to the scratch folder', '--max-wait', '2s', '--', ...cmd], { env });
  assert.equal(held.code, 74, 'without --disk its runs say it isn\'t small');
});

// 2026-11-26: with 3.1 GB free and swap at 8.3 GB, an agent's xcrun simctl shutdown, wrapped in
// dibs run sim by the guard, waited for 5.1 GB of free disk.
test('a command that only frees (simctl shutdown, delete, runtime delete) never waits on the disk floor or swap', async t => {
  const { freesOnly } = await import('../src/schedule.mjs');
  assert.deepEqual([['xcrun', 'simctl', 'shutdown', 'ABCD'], ['xcrun', 'simctl', 'delete', 'unavailable'], ['/usr/bin/xcrun', 'simctl', 'erase', 'all'],
    ['xcrun', 'simctl', 'runtime', 'delete', 'X'], ['sh', '-c', 'xcrun simctl shutdown "$SIM"'], ['sh', '-c', 'xcrun simctl shutdown X && make']].map(freesOnly),
  [true, true, false, true, false, false], 'an erased simulator writes it all again at its next start; a variable or anything chained to it might do more');
  assert.equal(freesOnly(['xcrun', 'simctl', 'boot', 'X']), false);
  const h = tmp(t), bin = tmp(t, 'bin');
  // simctl itself never runs in a test: this xcrun only says what it was asked.
  fs.writeFileSync(path.join(bin, 'xcrun'), '#!/bin/sh\necho "xcrun $*"\n', { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}`, DIBS_FAKE_MACHINE: JSON.stringify({ ...MACHINE, diskFree: 3.1 * G, diskTotal: 500 * G, swapUsed: 8.3 * G, swapGrowth: 1.5 * G, swapRecent: 1.5 * G, vmPressure: 1 }) };
  const off = sync(h, ['run', 'heavy', '-m', 'shut down the test simulator', '--max-wait', '2s', '--', 'xcrun', 'simctl', 'shutdown', 'ABCD'], { env });
  assert.equal(off.code, 0, off.err);
  assert.equal(off.out, 'xcrun simctl shutdown ABCD\n');
  const boot = sync(h, ['run', 'heavy', '-m', 'boot the test simulator', '--max-wait', '2s', '--', 'xcrun', 'simctl', 'boot', 'ABCD'], { env });
  assert.equal(boot.code, 74, 'booting one still waits for room');
});

test('when swap is what grew on the disk, a disk wait names what holds the most memory', async t => {
  const { hogsOnce, hogHint } = await import('../src/hogs.mjs');
  const mem = path.join(tmp(t, 'mem'), 'use.json');
  fs.writeFileSync(mem, JSON.stringify({ [process.pid]: 2.5 * G }));
  process.env.DIBS_FAKE_MEMORY = mem;
  t.after(() => { delete process.env.DIBS_FAKE_MEMORY; fs.rmSync(path.join(HOME, 'hogs.json'), { force: true }); });
  const t0 = Date.now();
  await hogsOnce({ minDisk: '5G' }, { diskFree: 3.1 * G, swapUsed: 6 * G }, t0);
  await hogsOnce({ minDisk: '5G' }, { diskFree: 3.1 * G, swapUsed: 8.3 * G }, t0 + 11 * 6e4);
  const said = hogHint(t0 + 11 * 6e4);
  assert.match(said, /Growing fastest: swap, up 2\.3 GB in 11 min\. Swap grows with memory in use; the most is held by node [^(]*\(2\.5 GB\)/);
});

// 2026-11-26: a --disk 50M test run sat 8th in line for over an hour behind suites the floor held.
test('under the floor, a job that writes next to nothing passes waiters the floor holds', () => {
  const stuck = { id: 1, res: ['test'], who: 'suite', mem: 2 * G, cpu: 1, disk: 0, pid: 1, enq: T - 60e3, key: 'test|npm run suite', kind: 'run' };
  const me = { id: 2, res: ['test'], who: 'me', mem: 2 * G, cpu: 1, disk: 50 * M, diskDeclared: true, pid: 1, enq: T, key: 'test|node --test one', kind: 'run' };
  const busy = { id: 3, kind: 'run', res: ['test'], who: 'o', mem: 1 * G, cpu: 1, start: T - 60e3, pid: 1, key: 'test|x' };
  const tight = { ...cfg, resources: { ...cfg.resources, test: { ...cfg.resources.test, slots: 2 } } };
  const was = process.env.DIBS_FAKE_MACHINE;
  process.env.DIBS_FAKE_MACHINE = JSON.stringify({ ...MACHINE, memTotal: 16 * G, memFree: 67, cores: 10, swapGrowth: 0, diskDrain: 0, diskFree: 4.5 * G });
  try {
    assert.equal(verdict({ leases: [busy], queue: [stuck, me] }, stuck, tight, [], T).rule, 'disk');
    const v = verdict({ leases: [busy], queue: [stuck, me] }, me, tight, [], T);
    assert.equal(v.ok, true, JSON.stringify(v));
  } finally { process.env.DIBS_FAKE_MACHINE = was; }
});
