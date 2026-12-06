// The disk report (src/diskreport.mjs): dibs disk names the biggest users of the
// machine's disk, dibs's or not, with what each is, who made it, when it was last
// used, whether it can go and the command; the low disk notice and the disk alert
// name the top three. dibs deletes none of it. From 2026-11-28: the cleaner freed
// 0 bytes while the space sat in simulators, worktrees, swap and DerivedData.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { G, MACHINE, tmp, sync, flat, posixFile } from './helpers.mjs';

const test = posixFile(nodeTest, 'the report measures with du, which Windows lacks');
const KB = 1024;
const DAY = 864e5;

function fill(dir, bytes) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `f${Math.random()}`), Buffer.alloc(bytes, 1));
}
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' });
// Make a worktree look untouched since `ms` ago, as git's own files say.
function untouched(repo, name, ms) {
  const when = new Date(Date.now() - ms);
  for (const f of ['index', 'HEAD', 'logs/HEAD']) { try { fs.utimesSync(path.join(repo, '.git/worktrees', name, f), when, when); } catch {} }
}

// A machine in miniature: two places, an agent's scratch folder, swap, and a repo with three worktrees:
// one merged and untouched for days, one with commits main lacks, one merged but holding uncommitted work.
function machine(t) {
  const base = fs.realpathSync(tmp(t, 'report'));
  const home = path.join(base, 'dibs');
  fs.mkdirSync(home);
  const sims = path.join(base, 'Devices'), derived = path.join(base, 'DerivedData');
  // 900 KB, and on Linux du adds the folder's own 4 KB block: 904 KB.
  fill(sims, 900 * KB);
  fill(derived, 300 * KB);
  fill(path.join(base, `claude-${process.getuid()}`, '-proj', 'sess-x', 'scratchpad'), 120 * KB);
  const projects = path.join(base, 'projects'), repo = path.join(projects, 'app');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hi\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'first');
  for (const b of ['done', 'wip', 'dirty']) git(repo, 'worktree', 'add', '-q', '-b', b, path.join(projects, `app-${b}`));
  fill(path.join(projects, 'app-done', 'node_modules'), 500 * KB);
  fill(path.join(projects, 'app-wip', 'build'), 400 * KB);
  fill(path.join(projects, 'app-dirty', 'out'), 200 * KB);
  // Ignored output, so app-done counts as clean with its node_modules in it.
  fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'node_modules/\nbuild/\nout/\n');
  fs.writeFileSync(path.join(projects, 'app-wip', 'b.txt'), 'new\n');
  git(path.join(projects, 'app-wip'), 'add', 'b.txt');
  git(path.join(projects, 'app-wip'), 'commit', '-qm', 'work in progress');
  fs.writeFileSync(path.join(projects, 'app-dirty', 'a.txt'), 'changed\n');
  for (const b of ['done', 'wip', 'dirty']) untouched(repo, `app-${b}`, 5 * DAY);
  // The trail saw web-agent commit in app-wip (src/trailnote.mjs writes these from the hook).
  fs.writeFileSync(path.join(home, 'trail.jsonl'), JSON.stringify({ at: Date.now() - 6 * DAY, sid: 's1', who: 'web-agent', kind: 'commit', dir: path.join(projects, 'app-wip') }) + '\n');
  const env = {
    DIBS_DISK_GB: String(100 * KB),   // 100 KB stands for a gigabyte, so 10 KB makes the list
    DIBS_CLAUDE_TMP: base, DIBS_SESSIONS: path.join(base, 'sessions'), DIBS_DISK_ROOTS: JSON.stringify([projects]),
    DIBS_DISK_PLACES: JSON.stringify([
      { path: sims, name: 'simulators', what: 'every simulator, with its apps and data', safe: 'ask', why: 'each keeps its apps and data', cmd: 'xcrun simctl delete unavailable' },
      { path: derived, name: 'DerivedData', what: 'Xcode build output', safe: 'yes', why: 'Xcode builds it again', cmd: 'rm -rf DerivedData/*' }]),
    DIBS_FAKE_MACHINE: JSON.stringify({ ...MACHINE, diskFree: 3 * G, swapUsed: 2 * KB * KB }),
  };
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ minDisk: '5G' }));
  return { base, home, env, projects, repo };
}

test("dibs disk names the biggest users on the machine, dibs's or not: what each is, who made it, when it was last used, whether it can go and the command; nothing is deleted", t => {
  const { home, env, projects, repo } = machine(t);
  const r = sync(home, ['disk'], { env });
  assert.equal(r.code, 0, r.err);
  const out = r.out;
  assert.match(out, /Biggest on this machine \(measured .*; dibs deletes none of these\)/);
  // Biggest first: swap (2 MB), the simulators (900 KB), then the merged worktree with its node_modules.
  const order = ['swap', 'simulators', 'app-done', 'app-wip', 'DerivedData', 'app-dirty', "agents' scratch folders"].map(n => out.indexOf(n));
  assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), out);
  assert.match(flat(out), /swap memory written out to disk keep: it isn't files/);
  assert.match(flat(out), /simulators +\S+ every simulator, with its apps and data ask first: each keeps its apps and data \$ xcrun simctl delete unavailable/);
  assert.match(flat(out), /DerivedData +\S+ Xcode build output safe to delete: Xcode builds it again \$ rm -rf DerivedData\/\*/);
  assert.match(flat(out), /agents' scratch folders .*keep: only the session that made each folder deletes in it/);
  // The merged, clean, untouched worktree: likely removable, with git's own command.
  assert.match(flat(out), /app-done .*git worktree of \S*app on branch done, .*last used 5 days ago likely removable: its branch is all in main, nothing is uncommitted, and nobody has touched it in 5 days \$ git -C \S*app worktree remove \S*app-done/);
  assert.match(flat(out), /app-wip .*on branch wip, .*first commit there by web-agent.* ask first: its branch has commits main doesn't; ask web-agent first/);
  assert.match(flat(out), /app-dirty .*ask first: its branch is in main but it has uncommitted changes/);
  assert.match(flat(out), /Likely removable worktrees \(merged, nothing uncommitted, untouched for days\): \S*app-done\. dibs never removes them\./);
  assert.doesNotMatch(out, /Likely removable worktrees[^\n]*app-(wip|dirty)/);
  for (const b of ['done', 'wip', 'dirty']) assert.ok(fs.existsSync(path.join(projects, `app-${b}`)), `app-${b} is still there`);
  assert.match(execFileSync('git', ['-C', repo, 'worktree', 'list'], { encoding: 'utf8' }), /app-done/);

  const json = JSON.parse(sync(home, ['disk', '--json'], { env }).out).machine;
  const done = json.rows.find(x => x.path?.endsWith('app-done'));
  assert.equal(done.safe, 'likely');
  assert.equal(done.branch, 'done');
  assert.ok(json.likely.some(p => p.endsWith('app-done')));
});

test('a worktree an agent session is working in is never called removable, merged or not', t => {
  const { base, home, env, projects } = machine(t);
  const sessions = path.join(base, 'sessions');
  fs.mkdirSync(sessions);
  // This test's own process stands for the session's: it's running.
  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'sess-live', name: 'cleanup-agent', cwd: path.join(projects, 'app-done') }));
  const json = JSON.parse(sync(home, ['disk', '--json'], { env }).out).machine;
  const done = json.rows.find(x => x.path?.endsWith('app-done'));
  assert.equal(done.safe, 'no');
  assert.equal(done.why, 'in use now by cleanup-agent');
  assert.deepEqual(json.likely, []);
});

test("under the floor, the board's disk alert and the low disk notice name the top three from the report", t => {
  const { home, env } = machine(t);
  assert.equal(sync(home, ['disk'], { env }).code, 0);
  const alert = JSON.parse(sync(home, ['alerts', '--json'], { env }).out).find(a => a.id === 'disk');
  assert.match(alert.fix, /Biggest on this machine: swap 2 MB; simulators 90\d KB; worktree \S*app-done \d+ KB, likely done with\. dibs disk says who made each and how to free it\.$/);
  // The notice reads the same report (src/diskwarn.mjs noteText), in a node run against this home.
  const note = execFileSync(process.execPath, ['--input-type=module', '-e',
    "const { noteText } = await import(process.argv[1]); console.log(noteText({ running: [], waiting: [], growing: false }, { diskFree: 3 * 1024 ** 3 }, 5 * 1024 ** 3, '', null))",
    path.resolve(import.meta.dirname, '../src/diskwarn.mjs')], { env: { ...process.env, ...env, DIBS_HOME: home }, encoding: 'utf8' });
  assert.match(note, /free disk is critically low: 3\.0 GB left.*\. Biggest on this machine: swap 2 MB; simulators 90\d KB; worktree \S*app-done \d+ KB, likely done with\. dibs disk says who made each/s);
});

test("measuring is bounded: a folder du can't finish in time is left out and said so, and the rest are listed", t => {
  const { base, home, env } = machine(t);
  // A du that hangs on the simulators, as one walking a phone's mount would.
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'du'), '#!/bin/sh\ncase "$*" in *Devices*) exec sleep 30;; esac\nexec /usr/bin/du "$@"\n', { mode: 0o755 });
  const t0 = Date.now();
  const r = sync(home, ['disk'], { env: { ...env, PATH: `${bin}:${process.env.PATH}`, DIBS_DISK_CAP: '3000' } });
  assert.equal(r.code, 0, r.err);
  assert.ok(Date.now() - t0 < 20e3, `took ${Date.now() - t0} ms`);
  assert.doesNotMatch(r.out, /simulators/);
  assert.match(r.out, /DerivedData/);
  assert.match(r.out, /1 folder took too long to measure and isn't listed\./);
});
