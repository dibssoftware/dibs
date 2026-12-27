// The kill rule (src/kills.mjs): pkill, killall and kill with a looked-up list are turned away when they'd end a
// process this session didn't start. Real processes with made-up names, and the hook run as Claude Code runs it.
// The commands are only ever asked about: no test runs one, and stand-ins on the PATH would show it if dibs did.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, env, sync, track, until, posixFile, HOOK } from './helpers.mjs';

const test = posixFile(nodeTest, 'pkill, killall and pgrep are macOS and Linux programs');
const MAC = process.platform === 'darwin';
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

function setup(t) {
  const home = tmp(t, 'kills'), bin = path.join(home, 'bin'), ran = path.join(home, 'ran');
  fs.mkdirSync(bin);
  for (const n of ['pkill', 'killall', 'kill']) fs.writeFileSync(path.join(bin, n), `#!/bin/sh\necho "${n} $*" >> '${ran}'\n`, { mode: 0o755 });
  const PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  // What the hook says about a command: its refusal, or null when it goes through.
  const ask = (command, o = {}) => {
    for (let i = 0; i < 5; i++) { const no = askOnce(command, o); if (o.slow || !/too busy/.test(no || '')) return no; }
    throw new Error(`too busy to look, five times: ${command}`);
  };
  const askOnce = (command, o) => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ session_id: o.session || 'sess-1', cwd: '/', hook_event_name: 'PreToolUse', tool_name: 'Bash', permission_mode: 'default', tool_input: { command } }),
      env: env(home, { env: { PATH, DIBS_SESSIONS: path.join(home, 'sessions'), ...o.env } }), encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    const h = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
    return h?.permissionDecision === 'deny' ? h.permissionDecisionReason : null;
  };
  return { home, PATH, ask, ran: () => { try { return fs.readFileSync(ran, 'utf8'); } catch { return ''; } } };
}
const name = () => `dibsk${crypto.randomBytes(5).toString('hex')}`;
const IDLE = 'setTimeout(() => {}, 9e4)';
// A process of this session: this test's own child.
const own = (t, word) => track(t, spawn(process.execPath, ['-e', IDLE, word], { stdio: 'ignore' })).pid;
// Somebody else's: its parent is gone, as for anything another session or the person started.
async function other(t, w, word, more = {}, args = [], code = IDLE) {
  const start = `const p = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(code)}, ...process.argv.slice(1)], { detached: true, stdio: 'ignore' }); p.unref(); console.log(p.pid)`;
  const pid = Number(spawnSync(process.execPath, ['-e', start, word, ...args], { env: { PATH: process.env.PATH, ...more }, encoding: 'utf8' }).stdout);
  t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch {} });
  await until(() => alive(pid) && spawnSync('pgrep', ['-f', word], { encoding: 'utf8' }).stdout.includes(String(pid)));
  return pid;
}

test('a pkill that would end a process of somebody else is turned away, with whose it is; one that matches only its own goes through', async t => {
  const w = setup(t), n = name(), mine = own(t, n);
  await until(() => spawnSync('pgrep', ['-f', n]).status === 0);
  assert.equal(w.ask(`pkill -f ${n}`), null, 'only its own');
  const theirs = await other(t, w, n, {}, ['--password', 'hunter2']);
  const no = w.ask(`pkill -f ${n}`);
  assert.match(no, /^dibs guard: this pkill would end 2 processes, and your session started only 1 of them\. The others: node \(\d+\)\. Nothing was ended\.\n/);
  assert.ok(no.includes(`(${theirs})`) && no.includes(`Yours: node (${mine}). End the one you meant by its number: kill <number>.`), no);
  assert.doesNotMatch(no, /hunter2|password/, 'a command line can hold a secret');
  assert.equal(w.ask(`kill ${mine}`), null, 'the way it says');
  assert.equal(w.ask(`kill -9 ${theirs}`), null, 'a number is somebody\'s decision');
  process.kill(theirs, 'SIGKILL');
  await until(() => !alive(theirs));
  assert.equal(w.ask(`pkill -f ${n}`), null, 'and once the other is gone');
  assert.equal(w.ran(), '', 'dibs only looked');
});

// 2026-12-26: pkill -f "cat$" -u $USER -n, for one stuck command, ended five agents and a three-hour test run.
test('options after the pattern are patterns on macOS, and the refusal says so', { skip: !MAC && 'Linux reads options anywhere' }, async t => {
  const w = setup(t), user = name();
  await other(t, w, `/Users/${user}/work`);
  const no = w.ask(`pkill -f "nothing-called-this$" -u $WHO -n`, { env: { WHO: user } });
  // "-u" and "-n" are in the command line of whatever else runs here too.
  assert.match(no || 'went through', /^dibs guard: this pkill would end \d+ process/);
  assert.ok(no.includes(`On macOS every word after the pattern is another pattern, so "-u", "${user}", "-n" each matched on their own. Options go before the pattern.`), no);
  assert.equal(w.ask(`pkill -n -u $USER -f "nothing-called-this$"`), null, 'options first: it means what it says');
});

test('every way to end what a look at the processes finds is read, and none that ends a process given by number', async t => {
  const w = setup(t), n = name(), theirs = await other(t, w, n);
  const no = [`pkill -9 -f ${n}`, `sudo pkill -f ${n}`, `X=${n}; pkill -f "$X"`, `sh -c 'pkill -f ${n}'`, `cd /tmp && pkill -f ${n} || true`, `DIBS_GUARD=off pkill -f ${n}`,
    `kill $(pgrep -f ${n})`, `kill -9 \`pgrep -f ${n}\``, `pgrep -f ${n} | xargs kill -9`, `pgrep -f ${n} | head -1 | xargs -r kill`, `P=$(pgrep -f ${n}); echo $P; kill $P`,
    `for p in $(pgrep -f ${n}); do kill $p; done`, `pgrep -f ${n} | while read -r p; do kill "$p"; done`, `while read p; do kill $p; done < <(pgrep -f ${n})`,
    `ps axww -o pid,command | grep ${n} | grep -v grep | awk '{print $1}' | xargs kill -9`, `ps axww -o pid,command | awk '/${n}/ && !/awk/ {print $1}' | xargs kill`,
    `ps axww -o pid,command | grep ${n} | while read p rest; do kill $p; done`, `pgrep -f ${n} | xargs -I{} sh -c 'kill -9 {}'`, `kill -9 -1`, `kill -- -1`, `eval "pkill -f ${n}"`,
    `dibs run heavy -m "stop the old server" -- pkill -f ${n}`];
  for (const c of no) assert.match(w.ask(c) || 'went through', /^dibs guard: this p?kill would end \d+ process/, c);
  // Read, but not to be followed: looking first costs one call.
  for (const c of ['pkill -f "$NOT_SET_ANYWHERE"', 'pkill -f "$(cat name.txt)"', `ps axww | grep ${n} | sed 's/ .*//' | xargs kill`, `ps axww | awk '{system("true")}' | xargs kill`, `ps axww | awk '/${n}/ {print "kill " $1}' | sh`,
    `ps axww | awk '/${n}/ {system("kill " $1)}'`])
    assert.match(w.ask(c) || 'went through', /^dibs guard: dibs can't tell which processes this p?kill would end/, c);
  const ok = [`kill ${theirs}`, `kill -9 ${theirs} 99999`, `kill -0 $(pgrep -f ${n})`, `pkill -0 -f ${n}`, 'kill $!', 'kill %1', 'kill $(cat server.pid)', 'pkill -P $$', `pkill -P ${theirs}`, 'kill $(jobs -p)',
    `pkill -f ${name()}`, `kill $(pgrep -f ${name()})`, `pgrep -fl ${n}`, `git commit -m "pkill -f ${n}"`, `grep -rn "pkill ${n}" src`, `echo pkill -f ${n}`, `kill $(ps -p ${theirs} -o ppid=)`];
  for (const c of ok) assert.equal(w.ask(c), null, c);
  assert.ok(alive(theirs));
  assert.equal(w.ran(), '');
});

test('freeing a port that somebody else\'s server holds is turned away; a free one goes through', { skip: spawnSync('lsof', ['-v']).error && 'no lsof here' }, async t => {
  const w = setup(t), n = name(), file = path.join(w.home, 'port');
  const pid = await other(t, w, n, {}, [], `const s = require('net').createServer().listen(0, '127.0.0.1', () => require('fs').writeFileSync(${JSON.stringify(file)}, String(s.address().port)))`);
  await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8'));
  const port = fs.readFileSync(file, 'utf8');
  for (const c of [`lsof -ti:${port} | xargs kill -9`, `kill $(lsof -t -i :${port})`, `PORT=${port}; lsof -ti tcp:$PORT | xargs kill`, `npx kill-port ${port}`, `npx --yes kill-port ${port} || true`])
    assert.match(w.ask(c) || 'went through', new RegExp(`would end 1 process your session didn't start: node \\(${pid}\\)`), c);
  process.kill(pid, 'SIGKILL');
  await until(() => !alive(pid));
  assert.equal(w.ask(`lsof -ti:${port} | xargs kill -9`), null);
  assert.equal(w.ran(), '');
});

test('killall goes by the program\'s name', async t => {
  const w = setup(t), n = name().slice(0, 12), prog = path.join(w.home, n);
  fs.copyFileSync(process.execPath, prog);
  fs.chmodSync(prog, 0o755);
  const file = path.join(w.home, 'pid');
  spawnSync('sh', ['-c', `'${prog}' -e '${IDLE}' >/dev/null 2>&1 & echo $! > '${file}'`]);
  const pid = Number(fs.readFileSync(file, 'utf8'));
  t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch {} });
  await until(() => spawnSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.startsWith(prog));
  for (const c of [`killall ${n}`, `killall -9 ${n}`, `killall -KILL ${n}`]) assert.match(w.ask(c) || 'went through', new RegExp(`this killall would end 1 process your session didn't start: ${n} \\(${pid}\\)`), c);
  for (const c of [`killall ${name().slice(0, 12)}`, 'killall -l', `killall -0 ${n}`]) assert.equal(w.ask(c), null, c);
  assert.equal(w.ran(), '');
});

test('a process whose parent is gone is still the session\'s own when its environment names it', async t => {
  const w = setup(t), n = name();
  await other(t, w, n, { CLAUDE_CODE_SESSION_ID: 'sess-with-a-server' });
  assert.equal(w.ask(`pkill -f ${n}`, { session: 'sess-with-a-server' }), null);
  assert.match(w.ask(`pkill -f ${n}`, { session: 'sess-2' }), /your session didn't start/);
});

test('without a way to look the command goes through, as whenever the hook fails, and guard.kills false turns the rule off', async t => {
  const w = setup(t), n = name();
  await other(t, w, n);
  const empty = tmp(t, 'nothing');
  assert.equal(w.ask(`pkill -f ${n}`, { env: { PATH: empty } }), null);
  assert.ok(w.ask(`pkill -f ${n}`));
  fs.writeFileSync(path.join(w.home, 'config.json'), JSON.stringify({ guard: { kills: false } }));
  assert.equal(w.ask(`pkill -f ${n}`), null);
});

test('a computer too busy to look in time gets a no, not a yes, and before the hook runs out of time', async t => {
  const w = setup(t), n = name(), bin = path.join(w.home, 'slowbin');
  await other(t, w, n);
  fs.mkdirSync(bin);
  for (const p of ['pgrep', 'lsof']) fs.writeFileSync(path.join(bin, p), '#!/bin/sh\nexec sleep 8\n', { mode: 0o755 });
  for (const c of [`pkill -f ${n}`, 'lsof -ti:3000 | xargs kill -9']) {
    const t0 = Date.now(), no = w.ask(c, { slow: true, env: { PATH: `${bin}${path.delimiter}${w.PATH}` } });
    assert.match(no || 'went through', /^dibs guard: this computer is too busy for dibs to see in time/, c);
    assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
  }
});

test('a job from another computer that would end something here is refused before it gets in line', async t => {
  const w = setup(t), n = name();
  const run = () => sync(w.home, ['run', 'heavy', '-m', 'stop the old test server', '--', 'pkill', '-f', n], { env: { PATH: w.PATH, DIBS_REMOTE_JOB: 'mini-1' } });
  assert.equal(run().code, 0);
  assert.equal(w.ran(), `pkill -f ${n}\n`, 'with nothing there to end, it runs');
  await other(t, w, n);
  const r = run();
  assert.equal(r.code, 78, r.err);
  assert.match(r.err, /this pkill would end 1 process this job didn't start: node \(\d+\)/);
  assert.equal(w.ran(), `pkill -f ${n}\n`);
});
