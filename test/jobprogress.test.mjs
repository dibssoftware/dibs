// How far a running job is: what it reports with dibs progress, what dibs
// reads in its output, the time left from its own rate, and the alert and
// notice when it falls far off its own pace (src/jobprogress.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { BIN, tmp, env, sync, bg, track, until, board, flat, posixOnly } from './helpers.mjs';

const MIN = 6e4;
const NODE = process.execPath;
const dibs = (...words) => [`"${NODE}"`, `"${BIN}"`, ...words].join(' ');
const json = (h, args) => JSON.parse(sync(h, args, { agent: 'viewer' }).out);

// A process that stands for a running job's dibs: a lease written into the state names its pid.
function standIn(t) {
  const p = track(t, spawn('sleep', ['300'], { stdio: 'ignore' }));
  return p.pid;
}
// A state with leases already running, as a job of hours would leave it.
const writeState = (h, leases, queue = []) => fs.writeFileSync(path.join(h, 'state.json'), JSON.stringify({ seq: 50, leases, queue }));
const lease = (pid, o) => ({ kind: 'run', res: ['heavy'], who: 'solver', sessionId: 'sess-solver', pid, cmd: 'python solve.py', key: 'heavy|python solve.py',
  purpose: 'solve the river spots for the report', mem: 1024 ** 3, cpu: 1, ...o });

test('a job that says how far it is: the board shows it, and the job waiting behind it hears it in its wait line', async t => {
  const h = tmp(t);
  const job = bg(t, h, ['run', 'heavy', '-m', 'solve the river flops for the report', '--', 'sh', '-c', `${dibs('progress', '1200/9000', '"flops solved"')}; sleep 60`], { agent: 'solver' });
  await until(() => board(h).held[0]?.progress?.pct > 13);
  assert.match(flat(sync(h, [], { agent: 'viewer' }).out), /solver \(#\d+\) is running a heavy job, 13% done, 1200\/9000 flops solved/);
  const waiter = bg(t, h, ['run', 'heavy', '-m', 'unit tests for the login fix', '--', 'true'], { agent: 'api' });
  await until(() => /13% done, 1200\/9000 flops solved/.test(flat(waiter.err)));
  assert.match(flat(waiter.err), /Waiting for solver's solve the river flops for the report to finish \(13% done, 1200\/9000 flops solved/);
  job.kill('SIGTERM');
  assert.equal(await waiter.done, 0);
});

test('progress lines in a job output that goes to a file show on the board, and the output reaches the file untouched', { skip: posixOnly('reads the output file through /proc or lsof') }, async t => {
  const h = tmp(t);
  const file = path.join(h, 'out.txt');
  const fd = fs.openSync(file, 'w');
  // A coverage figure and a date after the progress line aren't progress: the newest real one is 40%.
  const lines = ['[ 10%] Building parser', '[ 40%] Building solver', 'Coverage: 87% of lines', '11/28 10:00 cache warm'].map(x => `'${x}'`).join(' ');
  track(t, spawn(NODE, [BIN, 'run', 'test', '-m', 'build the solver for the report', '--', 'sh', '-c', `printf '%s\\n' ${lines}; sleep 60`], { env: env(h, { agent: 'builder' }), stdio: ['ignore', fd, fd] }));
  fs.closeSync(fd);
  await until(() => board(h).held[0]?.progress?.pct != null);
  assert.equal(board(h).held[0].progress.pct, 40);
  assert.match(flat(sync(h, [], { agent: 'viewer' }).out), /builder \(#\d+\) is running tests, 40% done/);
  assert.match(fs.readFileSync(file, 'utf8'), /\[ 40%\] Building solver\nCoverage: 87% of lines\n/);
});

test('dibs progress 40% alone outside a job is refused with how to name one; --job names it; inside a job, words still post the agent\'s own progress', async t => {
  const h = tmp(t);
  const alone = sync(h, ['progress', '40%']);
  assert.equal(alone.code, 2);
  assert.match(alone.err, /says how far a job is, from inside it .*dibs progress 40% --job <id>.*Nothing was posted/);
  bg(t, h, ['run', 'test', '-m', 'solve the river flops for the report', '--', 'sh', '-c', `${dibs('progress', '"checked the inputs, starting the solve"')}; ${dibs('progress', '25%')}; sleep 60`], { agent: 'solver' });
  await until(() => board(h).held[0]?.progress?.pct === 25);
  assert.deepEqual(json(h, ['progress', '--json']).map(p => p.text), ['checked the inputs, starting the solve'], 'words are a post, as before');
  const named = sync(h, ['progress', '55%', '--job', '1']);
  assert.equal(named.code, 0, named.err);
  assert.match(named.out, /^#1: 55% done\. The board shows it/);
  assert.equal(board(h).held[0].progress.pct, 55);
  const gone = sync(h, ['progress', '55%', '--job', '99']);
  assert.equal(gone.code, 1);
  assert.match(gone.err, /job #99 isn't running here.*Nothing was recorded/);
  assert.equal(sync(h, ['progress', '140%', '--job', '1']).code, 2, 'over 100% is bad usage');
});

test("a job's time left comes from its own rate: half done in an hour reads about an hour left", async t => {
  const h = tmp(t);
  const now = Date.now();
  writeState(h, [lease(standIn(t), { id: 7, start: now - 60 * MIN, progress: { pct: 50, src: 'job', at: now, seen: [[0, 0], [30 * MIN, 25], [60 * MIN, 50]] } })]);
  assert.match(flat(sync(h, [], { agent: 'viewer' }).out), /solver \(#\d+\) is running a heavy job, 50% done, about 1 hr left/);
  const left = board(h).held[0].remaining;
  assert.ok(left > 55 * MIN && left < 65 * MIN, `${left}`);
});

test('a job going at a sixth of its earlier speed: an alert names its agent, its work and who waits behind it, its agent hears once, and the job runs on', async t => {
  const h = tmp(t);
  const now = Date.now();
  // 1% a minute for an hour, then 10% in the next hour.
  const seen = [[0, 0], [10 * MIN, 10], [20 * MIN, 20], [30 * MIN, 30], [40 * MIN, 40], [50 * MIN, 50], [60 * MIN, 60], [90 * MIN, 65], [120 * MIN, 70]];
  writeState(h, [lease(standIn(t), { id: 1, start: now - 120 * MIN, progress: { pct: 70, src: 'job', at: now, seen } })]);
  const waiter = bg(t, h, ['run', 'heavy', '-m', 'full test suite before the merge', '--', 'true'], { agent: 'api' });
  const notices = () => { try { return JSON.parse(fs.readFileSync(path.join(h, 'messages.json'), 'utf8')).messages.filter(m => m.once === 'slow:#1'); } catch { return []; } };
  await until(() => notices().length === 1);
  assert.match(notices()[0].text, /^your job #1 \("solve the river spots for the report", python solve\.py\) is going at a sixth of its earlier speed \(70% done after 2 hr\), while api's "full test suite before the merge" waits behind it for heavy\. dibs won't stop it\./);
  assert.equal(notices()[0].session, 'sess-solver', "to the job's own agent");
  const a = json(h, ['alerts', '--json']).find(x => x.id === 'slow:#1');
  assert.ok(a, 'an alert');
  assert.equal(a.level, 'warn', 'someone waits behind it');
  assert.equal(a.title, `solver's "solve the river spots for the report" is going at a sixth of its earlier speed (70% done after 2 hr), while api's "full test suite before the merge" waits behind it`);
  assert.match(a.fix, /^dibs won't stop it\. solver decides/);
  assert.match(flat(sync(h, [], { agent: 'viewer' }).out), /solver \(#\d+\) is running a heavy job, 70% done, about .* left, going at a sixth of its earlier speed/);
  assert.equal(board(h).held.length, 1, 'still running: dibs never stops it');
  assert.equal(notices().length, 1, 'once');
  waiter.kill('SIGTERM');
});

test('a job running three times as long as the same command usually takes is an alert, but only with real history behind it and a steady job is not', async t => {
  const h = tmp(t);
  const now = Date.now();
  const runs = n => Array.from({ length: n }, (_, i) => JSON.stringify({ key: 'heavy|python solve.py', dur: 10 * MIN, who: 'solver', at: now - (i + 2) * 36e5 })).join('\n') + '\n';
  // Steady: 1% a minute for 90 minutes, a different command with no history.
  const steady = Array.from({ length: 10 }, (_, i) => [i * 10 * MIN, i * 10]);
  const leases = pid => [lease(pid, { id: 1, start: now - 50 * MIN }),
    lease(pid, { id: 2, res: ['test'], key: 'test|python sweep.py', cmd: 'python sweep.py', purpose: 'sweep the turn spots', start: now - 90 * MIN, progress: { pct: 90, src: 'job', at: now, seen: steady } })];
  const pid = standIn(t);
  fs.writeFileSync(path.join(h, 'history.jsonl'), runs(2));
  writeState(h, leases(pid));
  assert.deepEqual(json(h, ['alerts', '--json']).filter(a => a.cause === 'slow'), [], 'two past runs are no history, and a steady job is fine');
  fs.writeFileSync(path.join(h, 'history.jsonl'), runs(5));
  writeState(h, leases(pid));
  const slow = json(h, ['alerts', '--json']).filter(a => a.cause === 'slow');
  assert.deepEqual(slow.map(a => a.id), ['slow:#1']);
  assert.equal(slow[0].level, 'note', 'nobody waits behind it');
  assert.equal(slow[0].title, `solver's "solve the river spots for the report" has run 50 min, 5 times as long as it usually takes (10 min)`);
  assert.match(flat(sync(h, [], { agent: 'viewer' }).out), /solver \(#\d+\) is running a heavy job, running 5 times as long as usual \(10 min\)/);
});

test('a job getting a sixth of the CPU its own runs usually get: the board, dibs why and the alert say it is starved, with the numbers', async t => {
  const h = tmp(t);
  const now = Date.now();
  // Its last four runs: 30 minutes each at 1.8 cores.
  fs.writeFileSync(path.join(h, 'history.jsonl'), Array.from({ length: 4 }, (_, i) => JSON.stringify({ key: 'heavy|python solve.py', dur: 30 * MIN, cpuMs: 54 * MIN, who: 'solver', at: now - (i + 2) * 36e5 })).join('\n') + '\n');
  // This one: 1.8 cores for 10 minutes, then 0.3 for 50.
  const cpuSeen = [[0, 0], [10 * MIN, 18 * MIN], [20 * MIN, 21 * MIN], [30 * MIN, 24 * MIN], [40 * MIN, 27 * MIN], [50 * MIN, 30 * MIN], [60 * MIN, 33 * MIN]];
  writeState(h, [lease(standIn(t), { id: 1, start: now - 60 * MIN, cpuMs: 33 * MIN, cpuSeen })]);
  const numbers = 'getting about a sixth of its usual processing \\(0\\.3 of the 1\\.8 cores its runs usually get\\)';
  assert.match(flat(sync(h, [], { agent: 'viewer' }).out), new RegExp(`solver \\(#\\d+\\) is running a heavy job, about 1 hr 10 min left, ${numbers}`), 'time left by work: 21 core-minutes to go at 0.3');
  const a = json(h, ['alerts', '--json']).find(x => x.id === 'slow:#1');
  assert.match(a.title, new RegExp(`^solver's "solve the river spots for the report" is starved, ${numbers}$`));
  bg(t, h, ['run', 'heavy', '-m', 'full test suite before the merge', '--', 'true'], { agent: 'api' });
  await until(() => board(h).waiting.length === 1);
  assert.match(flat(sync(h, ['why'], { agent: 'api' }).out), new RegExp(`Waiting for solver's solve the river spots for the report to finish \\(about 1 hr 10 min left, ${numbers}\\)`));
});

test("a run's CPU time goes into its history, so the next run of the command is judged against its own", async t => {
  const h = tmp(t);
  // It spins until dibs has added up half a second between two of its looks, however late those come: at a load
  // of 700 an 8-second spin got only one (the MacBook, 2026-12-30).
  const gate = path.join(h, 'gate'), busy = `const fs = require('fs'); while (!fs.existsSync(${JSON.stringify(gate)})) for (const t = Date.now(); Date.now() - t < 50;);`;
  const job = bg(t, h, ['run', 'test', '-m', 'spin the CPU until it has been measured', '--', NODE, '-e', busy], { env: { DIBS_SAMPLE_MS: '300' } });
  const spent = () => { try { return JSON.parse(fs.readFileSync(path.join(h, 'state.json'), 'utf8')).leases[0]?.cpuMs || 0; } catch { return 0; } };
  await until(() => spent() > 500, 90e3);
  fs.writeFileSync(gate, '');
  const r = await job.done;
  assert.equal(r, 0);
  const runs = fs.readFileSync(path.join(h, 'history.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x));
  assert.ok(runs.at(-1).cpuMs > 500, JSON.stringify(runs.at(-1)));
});
