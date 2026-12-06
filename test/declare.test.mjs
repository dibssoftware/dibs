// Every job says in plain words what it's doing (src/declare.mjs): a run, hold or
// later without words a person can follow is refused before anything gets in
// line, on every path, and jobs that came without words still show some.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { BIN, tmp, env, sync, track, until, posixFile } from './helpers.mjs';
import { declarationProblem, MIN_WORDS } from '../src/declare.mjs';
import { quoted } from '../src/style.mjs';
import { runArgs as workerArgs } from '../src/worker.mjs';
import { runArgs as laterArgs } from '../src/later.mjs';

const state = home => { try { return JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')); } catch { return { leases: [], queue: [] }; } };
const GOOD = 'write the marker file the check looks for';

test('a run without -m is refused with exit 2 before it gets in line, and shows the command to send again', t => {
  const home = tmp(t), ran = path.join(home, 'ran');
  const r = sync(home, ['run', 'test', '-p', 'low', '--', 'touch', ran]);
  assert.equal(r.code, 2, r.err);
  assert.ok(!fs.existsSync(ran), 'nothing ran');
  assert.equal(state(home).queue.length, 0, 'nothing got in line');
  assert.match(r.err, /dibs run needs -m with plain words saying what this does and why/);
  // The path as dibs quotes it for a shell: a Windows path's backslashes come in quotes.
  assert.ok(r.err.includes(`  dibs run test -p low -m "..." -- touch ${quoted([ran])}\n`), r.err);
  assert.match(r.err, /Like -m "run the login tests after fixing the redirect", not -m "npm test"/);
});

test('words that only repeat the command, too few words, shell, or the placeholder are refused too', t => {
  const home = tmp(t), ran = path.join(home, 'ran');
  for (const [words, why] of [['run touch ran', /only repeats the command/], ['touching', /is one word; it takes at least 3/],
    ['--force && echo $X | tee', /is shell, not words/], ['<what this does and why, in plain words>', /is still the placeholder/]]) {
    const r = sync(home, ['run', 'test', '-m', words, '--', 'touch', ran]);
    assert.equal(r.code, 2, words);
    assert.match(r.err, why, words);
    assert.ok(r.err.includes(`dibs run test -m "..." -- touch ${quoted([ran])}`), 'the -m it had is replaced, not kept');
  }
  assert.ok(!fs.existsSync(ran));
});

test('a run with plain words runs, and the board and its JSON lead with them', t => {
  const home = tmp(t), ran = path.join(home, 'ran');
  const r = sync(home, ['run', 'test', '-m', GOOD, '--', 'touch', ran]);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(ran));
  assert.equal(sync(home, ['hold', 'test', '--for', '5m', '-m', 'keep the test runner for a manual check']).code, 0);
  const b = JSON.parse(sync(home, ['--json']).out);
  assert.equal(b.held[0].purpose, 'keep the test runner for a manual check');
  assert.equal(b.held[0].declared, true);
  assert.match(sync(home, ['--detail']).out, /test +tester +\d+s {2}"keep the test runner for a manual check" {2}~/, 'the words come right after who and how long');
});

test('a hold needs words to start, but asking again for one you have does not', t => {
  const home = tmp(t);
  const r = sync(home, ['hold', 'test', '--for', '5m']);
  assert.equal(r.code, 2);
  assert.match(r.err, /dibs hold needs -m[\s\S]*dibs hold test --for 5m -m "\.\.\."/);
  assert.equal(state(home).leases.length, 0);
  assert.equal(sync(home, ['hold', 'test', '--for', '5m', '-m', 'keep the test runner for a manual check']).code, 0);
  const again = sync(home, ['hold', 'test', '--for', '10m']);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /You still have test/);
});

test('dibs later needs words too, and schedules nothing without them', t => {
  const home = tmp(t);
  const r = sync(home, ['later', 'test', '--in', '3h', '--', 'true']);
  assert.equal(r.code, 2);
  assert.match(r.err, /Nothing was scheduled \(exit 2\): it has no -m/);
  assert.match(r.err, /dibs later test --in 3h -m "\.\.\." -- true/);
  assert.equal(JSON.parse(sync(home, ['later', 'list', '--json']).out).jobs?.length ?? 0, 0);
});

test('a script\'s dibs run inside a run with words of its own needs none', t => {
  const home = tmp(t);
  const r = sync(home, ['run', 'test', '-m', 'build and test the app in one go', '--', process.execPath, BIN, 'run', 'test', '--', 'echo', 'nested']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /nested/);
});

// Jobs another machine or dibs later started may come from a dibs older than declarations.
test('a job sent by an older dibs, or scheduled by one, is never refused: it runs with words made from what is known', t => {
  const home = tmp(t);
  for (const v of ['DIBS_REMOTE_JOB', 'DIBS_LATER_JOB']) {
    const r = sync(home, ['run', 'test', '--', 'true'], { env: { [v]: '1' } });
    assert.equal(r.code, 0, `${v}: ${r.err}`);
  }
  const old = { id: 'j1', from: 'mini', res: ['xcode-build'], cmd: ['xcodebuild', 'build'], who: 'ios' };
  const sent = workerArgs(old);
  assert.equal(sent[sent.indexOf('-m') + 1], 'Building with Xcode, sent from mini, not described');
  const due = laterArgs({ id: 'l1', res: ['test'], cmd: ['npm', 'test'] });
  assert.equal(due[due.indexOf('-m') + 1], 'Running tests, not described');
  assert.equal(workerArgs({ ...old, purpose: GOOD })[sent.indexOf('-m') + 1], GOOD, 'its own words when it has them');
});

test('a job on the board from before declarations shows words made from what it was doing, never its command', t => {
  const home = tmp(t);
  const t0 = Date.now();
  fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify({ seq: 3, queue: [], leases: [
    { id: 1, kind: 'run', res: ['test'], who: 'old-agent', pid: process.pid, start: t0, expires: t0 + 36e5, mem: 0, cpu: 1, cmd: 'zsh -c cat x | grep y', key: 'test|zsh' },
    { id: 2, kind: 'hold', res: ['sim'], who: 'old-agent', pid: process.pid, start: t0, expires: t0 + 36e5, mem: 0, cpu: 0, cmd: '', key: 'sim|hold' },
    { id: 3, kind: 'run', res: ['deploy'], who: 'old-agent', pid: process.pid, start: t0, expires: t0 + 36e5, mem: 0, cpu: 1, cmd: 'xcrun simctl ui X', purpose: 'guard: simctl ui X', key: 'deploy|x' },
  ] }));
  const b = JSON.parse(sync(home, ['--json']).out);
  const of = id => b.held.find(l => l.id === id);
  assert.equal(of(1).purpose, 'Running tests, not described');
  assert.equal(of(1).declared, false);
  assert.equal(of(2).purpose, 'Holding the simulator, not described');
  assert.equal(of(3).purpose, 'Deploying, not described', "a guard label is its command, so it doesn't count as words");
  assert.match(sync(home, ['--detail']).out, /"Running tests, not described"/);
});

test('the check itself: what counts as words', () => {
  assert.equal(MIN_WORDS, 3);
  assert.equal(declarationProblem('run the login tests after fixing the redirect', ['npm', 'test'], ['test']), null);
  assert.equal(declarationProblem('ship the docs fix to staging', ['./ship.sh'], ['deploy']), null, 'one shared word is fine');
  assert.match(declarationProblem('run the tests', ['npm', 'test'], ['test']), /only repeats the command/, 'plurals and filler words count as the same');
  assert.match(declarationProblem('hold the sim', [], ['sim']), /only repeats the resource/);
  assert.equal(declarationProblem('keep the simulator for screenshots', null, ['sim']), null, 'a hold has no command');
  assert.match(declarationProblem('', ['true'], ['test']), /no -m/);
  assert.equal(declarationProblem('deploy the docs site', ['sh', '-c', 'cd docs && npm run build && npm run deploy -- --site docs'], ['deploy']), null,
    "only the program and its first words count as the command, so a long script's later words don't make good words a copy");
});

const shellTest = posixFile(test, 'bin/dibs.mjs hands run to src/thin.sh only under a POSIX shell');

// With anything held or waiting, bin/dibs.mjs's first line sends run straight to src/thin.sh.
shellTest('the thin shell path refuses a run without words the same way, and nothing waits or runs', async t => {
  const home = tmp(t), ran = path.join(home, 'ran');
  assert.equal(sync(home, ['hold', 'deploy', '--for', '5m', '-m', 'keep deploys still for a check'], { agent: 'other' }).code, 0);
  assert.ok(fs.readFileSync(path.join(home, 'state.json'), 'utf8').includes('"leases": ['), 'something is held, so the thin path is taken');
  // Run as the person's shell runs it: bin/dibs.mjs as a script, sh first.
  const p = track(t, spawn('/bin/sh', [BIN, 'run', 'deploy', '--', 'touch', ran], { env: env(home), stdio: ['ignore', 'pipe', 'pipe'] }));
  let err = '';
  p.stderr.on('data', d => (err += d));
  const code = await p.done;
  assert.equal(code, 2, err);
  assert.match(err, /dibs run needs -m/);
  assert.ok(!fs.existsSync(ran));
  assert.ok(!state(home).queue.some(q => q.pid === p.pid), 'nothing kept a place for it');
  // And through thin.sh directly, as a waiter it handed back would come again.
  const thin = spawnSync('/bin/sh', [path.join(path.dirname(BIN), '..', 'src', 'thin.sh'), BIN, 'run', 'deploy', '--', 'touch', ran], { env: env(home), encoding: 'utf8' });
  assert.equal(thin.status, 2, thin.stderr);
  assert.ok(!fs.existsSync(ran));
  await until(() => !state(home).queue.length);
});
