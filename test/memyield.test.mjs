// Memory counted by what jobs use, and the yield protocol: the learned size over --mem, small
// jobs through warning pressure, one disk floor in every message, and --pausable jobs that
// pause or step aside for urgent and long-waiting work, on the record.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// helpers first: it points DIBS_HOME at a temp folder and fakes the machine before any src module loads.
import { G, MACHINE, tmp, sync, bg, until, board, flat, posixOnly, allStopped, noneStopped } from './helpers.mjs';
import { memUsed, marginOf } from '../src/schedule.mjs';

const MIN = 6e4;
const NO_SIGSTOP = posixOnly("pausing needs SIGSTOP, which Windows doesn't have");
function home(t, config) {
  const h = tmp(t);
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify(config));
  return h;
}
const machine = m => ({ env: { DIBS_FAKE_MACHINE: JSON.stringify({ ...MACHINE, ...m }) } });
const events = h => { try { return fs.readFileSync(path.join(h, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const leaseOf = (h, agent) => board(h).held.find(l => l.who === agent);
// Runs of a command as dibs records them (src/state.mjs record), measured with fit().
function ran(h, key, mems, extra = {}) {
  const at = Date.now() - 10 * MIN;
  fs.appendFileSync(path.join(h, 'history.jsonl'), mems.map((mem, i) => JSON.stringify({ key, dur: 5000, who: 'x', at: at + i, mem, cpu: 1, fit: true, ...extra }) + '\n').join(''));
}

test('a command dibs has measured is planned at what it used plus a margin, more or less than its --mem', t => {
  const h = home(t, { resources: { t: { slots: 1, mem: '2G', cpu: 1 } } });
  ran(h, 't|true', [1 * G, 1 * G, 1 * G]);
  const when = JSON.parse(sync(h, ['when', 't', '--mem', '6G', '--json', '--', 'true']).out);
  assert.equal(when.mem, 1.25 * G, 'its runs peaked at 1 GB: planned at that plus a quarter-gigabyte margin, not the 6 GB it asked');
  assert.equal(when.askedMem, 6 * G);
  // Asked for more than this machine hands out, and refused before: its runs say it fits.
  const r = sync(h, ['run', 't', '--mem', '40G', '-m', 'check a big ask of a measured command', '--', 'true']);
  assert.equal(r.code, 0, r.err);
  // Runs from another project say nothing about this one.
  const other = home(t, { resources: { t: { slots: 1, mem: '2G', cpu: 1 } } });
  ran(other, 't|true', [1 * G, 1 * G, 1 * G], { repo: 'github.com/someone/else' });
  assert.equal(JSON.parse(sync(other, ['when', 't', '--mem', '6G', '--json', '--', 'true']).out).mem, 6 * G);
});

test('a measured run books what it uses plus a margin that grows with it, not a flat gigabyte', () => {
  const T = Date.now();
  // 2026-11-27: a solver asked 5 GB and used 2.3, steady for minutes.
  const solver = { id: 1, kind: 'run', res: ['heavy'], who: 's', mem: 5 * G, cpu: 2, start: T - 30 * MIN, pid: 1, key: 'k', use: { mem: 2.3 * G }, peak: { mem: 2.4 * G }, peakAt: T - 5 * MIN };
  assert.equal(marginOf(2.3 * G), 0.2 * 2.3 * G);
  assert.equal(memUsed({ leases: [solver], queue: [] }), 2.3 * G * 1.2, 'what it uses, plus a fifth');
  assert.equal(memUsed({ leases: [{ ...solver, use: { mem: 0.5 * G } }], queue: [] }), 0.75 * G, 'at least a quarter-gigabyte');
  assert.equal(memUsed({ leases: [{ ...solver, mem: 12 * G, use: { mem: 9 * G } }], queue: [] }), 10 * G, 'at most a gigabyte');
});

test('warning memory pressure lets a small job a person waits on start when the machine really has the room, one at a time', { skip: posixOnly('sleep jobs in sh') }, async t => {
  const h = home(t, { resources: { a: { slots: 3, mem: '0.5G', cpu: 1 }, b: { slots: 3, mem: '2G', cpu: 1 } } });
  const warn = machine({ vmPressure: 1, memAvail: 8 * G, memFree: 50 });
  const busy = bg(t, h, ['run', 'a', '-m', 'something else running here', '--', 'sleep', '60'], { agent: 'other', ...warn });
  await until(() => leaseOf(h, 'other')?.pgid);
  const normal = sync(h, ['run', 'b', '-m', 'nobody waits on this', '--no-wait', '--', 'true'], warn);
  assert.equal(normal.code, 75, 'normal work still waits on the pressure');
  assert.match(flat(normal.err), /memory pressure/);
  // A 2 GB browser run a person waits on, with 8 GB really free: it goes.
  const first = bg(t, h, ['run', 'b', '-p', 'high', '-m', 'the person is waiting on this', '--', 'sleep', '30'], { agent: 'first', ...warn });
  await until(() => leaseOf(h, 'first'));
  assert.equal(leaseOf(h, 'first').eased, true, 'let in through memory pressure');
  assert.match(sync(h, ['--detail'], { agent: 'viewer', ...warn }).out, /let in through memory pressure/);
  // One at a time: the next waits until that one's memory holds steady.
  assert.equal(sync(h, ['run', 'b', '-p', 'high', '-m', 'the person waits on this too', '--no-wait', '--', 'true'], warn).code, 75);
  first.kill('SIGTERM');
  await first.done;
  // Not with less really free than it needs plus a gigabyte.
  const tight = machine({ vmPressure: 1, memAvail: 2.5 * G, memFree: 50 });
  assert.equal(sync(h, ['run', 'b', '-p', 'high', '-m', 'the person waits on this', '--no-wait', '--', 'true'], tight).code, 75);
  // Nor at critical pressure.
  assert.equal(sync(h, ['run', 'b', '-p', 'high', '-m', 'the person waits on this', '--no-wait', '--', 'true'], machine({ vmPressure: 2, memAvail: 8 * G, memFree: 50 })).code, 75);
  busy.kill('SIGTERM');
});

test('every message about the disk floor gives the number enforced while the machine swaps', { skip: posixOnly('sleep jobs in sh') }, async t => {
  const h = home(t, { resources: { a: { slots: 3, mem: '0.5G', cpu: 1 } } });
  // 6.8 GB free with swap growing under maxSwap: the floor is 5 GB plus 3 GB kept for swap.
  const swapping = machine({ diskFree: 6.8 * G, swapUsed: 3 * G, swapGrowth: 1 * G, diskDrain: 0 });
  const busy = bg(t, h, ['run', 'a', '-m', 'something else running here', '--', 'sleep', '60'], { agent: 'other', ...swapping });
  await until(() => leaseOf(h, 'other')?.pgid);
  const r = sync(h, ['run', 'heavy', '-m', 'a solver run here', '--no-wait', '--', 'true'], swapping);
  assert.equal(r.code, 75);
  assert.match(flat(r.err), /dibs keeps 5\.0 GB free, 8\.0 GB while the machine swaps/);
  assert.match(flat(sync(h, [], { agent: 'viewer', ...swapping }).out), /8\.0 GB of disk is free \(6\.8 GB now; dibs keeps 5\.0 GB free, 8\.0 GB while the machine swaps/);
  assert.match(sync(h, ['--detail'], { agent: 'viewer', ...swapping }).out, /disk 6\.8 GB free \(floor 8\.0 GB while swapping, 5\.0 GB otherwise\)/);
  // Not swapping, under the floor: the same two numbers.
  const low = sync(h, ['run', 'heavy', '-m', 'a solver run here', '--no-wait', '--', 'true'], machine({ diskFree: 4 * G }));
  assert.match(flat(low.err), /the 5\.0 GB dibs keeps free, 8\.0 GB while the machine swaps/);
  busy.kill('SIGTERM');
});

// A job that counts as fast as it can on resource res, started with --pausable, so a stopped one is easy to see.
const LOOP = 'while :; do sleep 0.05; done';

test('a --pausable job is paused for a waiter that has waited long, resumes after, and the yield is on the record', { skip: NO_SIGSTOP }, async t => {
  const h = home(t, { resources: { t: { slots: 1, mem: '0.1G', cpu: 1 } } });
  const opts = { env: { DIBS_YIELD_AFTER: '1500' } };
  const job = bg(t, h, ['run', 't', '--pausable', '-m', 'a long solver that can pause', '--', 'sh', '-c', LOOP], { agent: 'solver', ...opts });
  await until(() => leaseOf(h, 'solver')?.pgid);
  const pgid = leaseOf(h, 'solver').pgid;
  const gate = path.join(h, 'waiter-may-finish');
  const waiter = bg(t, h, ['run', 't', '-m', 'a check that waited its turn', '--wait', '--', 'sh', '-c', `while [ ! -f '${gate}' ]; do sleep 0.1; done`], { agent: 'checker', ...opts });
  await until(() => leaseOf(h, 'checker'));
  await until(() => allStopped(pgid), 45e3);
  assert.equal(leaseOf(h, 'solver').pauses[0].who, 'checker');
  assert.match(sync(h, ['--detail'], { agent: 'viewer' }).out, /paused for checker/);
  fs.writeFileSync(gate, '');
  assert.equal(await waiter.done, 0);
  await until(() => !leaseOf(h, 'solver').pausedAt && noneStopped(pgid));
  const y = events(h).find(e => e.kind === 'yield');
  assert.deepEqual([y.who, y.toName, y.why, y.how], ['solver', 'checker', 'slot', 'pause']);
  assert.match(flat(sync(h, ['history', '--since', '1h']).out), /Yields .*solver's #\d+ \("a long solver that can pause"\) was paused for checker's #\d+ \("a check that waited its turn"\), for a slot/);
  job.kill('SIGTERM');
});

test('a job without --pausable is never stopped for a long waiter', async t => {
  const h = home(t, { resources: { t: { slots: 1, mem: '0.1G', cpu: 1 } } });
  const opts = { env: { DIBS_YIELD_AFTER: '500' } };
  const job = bg(t, h, ['run', 't', '-m', 'a long job', '--', 'sh', '-c', LOOP], { agent: 'solver', ...opts });
  await until(() => leaseOf(h, 'solver')?.pgid);
  const r = sync(h, ['run', 't', '-m', 'a quick check here', '--max-wait', '3s', '--', 'true'], { agent: 'checker', ...opts });
  assert.equal(r.code, 75);
  assert.ok(!leaseOf(h, 'solver').pausedAt);
  assert.ok(!events(h).some(e => e.kind === 'yield'));
  job.kill('SIGTERM');
});

// Saves its progress and exits 0 on SIGUSR1; run again, it finds the checkpoint and finishes.
const CHECKPOINTS = ck => `if [ -f '${ck}' ]; then echo "picked up from the checkpoint"; exit 0; fi; trap "echo saved > '${ck}'; exit 0" USR1; ${LOOP}`;

test('for memory, a --pausable job is asked to checkpoint, steps aside, and runs again behind the urgent job', { skip: NO_SIGSTOP }, async t => {
  const h = home(t, { budget: '2G', roomyMemFree: 101, resources: { a: { slots: 1, mem: '1.5G', cpu: 1 }, b: { slots: 1, mem: '1.5G', cpu: 1 } } });
  const ck = path.join(h, 'checkpoint');
  const solver = bg(t, h, ['run', 'a', '--pausable', '-m', 'pokerlab solver turn spots', '--', 'sh', '-c', CHECKPOINTS(ck)], { agent: 'solver' });
  await until(() => leaseOf(h, 'solver')?.pgid);
  const gate = path.join(h, 'urgent-may-finish');
  const urgent = bg(t, h, ['run', 'b', '-p', 'urgent', '-m', 'prod is down', '--', 'sh', '-c', `while [ ! -f '${gate}' ]; do sleep 0.1; done`], { agent: 'boss' });
  await until(() => leaseOf(h, 'boss'));
  assert.ok(fs.existsSync(ck), 'it saved its progress');
  assert.match(flat(urgent.err), /asked #\d+ \(solver's job on a, started with --pausable\) to save its progress and step aside so you can start/);
  fs.writeFileSync(gate, '');
  assert.equal(await urgent.done, 0);
  assert.equal(await solver.done, 0);
  // Back in line behind the urgent job: its second start came after that job ended.
  const ev = events(h);
  const bossEnd = ev.find(e => e.kind === 'end' && e.who === 'boss').at;
  const starts = ev.filter(e => e.kind === 'start' && e.who === 'solver');
  assert.equal(starts.length, 2, 'it ran twice: before stepping aside and after');
  assert.ok(starts[1].at >= bossEnd, 'not before the job it made room for was done');
  assert.match(flat(solver.out + solver.err), /stepped aside for boss's urgent job \(#\d+\), which needed the room: you started it with --pausable/);
  assert.match(solver.out, /picked up from the checkpoint/);
  const y = events(h).find(e => e.kind === 'yield');
  assert.deepEqual([y.who, y.toName, y.toPrio, y.why, y.how], ['solver', 'boss', 'urgent', 'memory', 'checkpoint']);
  assert.match(flat(sync(h, ['why'], { agent: 'solver' }).out), /solver's #\d+ \("pokerlab solver turn spots"\) stepped aside for boss's urgent #\d+ \("prod is down"\), for memory/);
});

test('a --pausable job that ignores SIGUSR1 is ended after the grace and put back in line', { skip: NO_SIGSTOP }, async t => {
  const h = home(t, { budget: '2G', roomyMemFree: 101, resources: { a: { slots: 1, mem: '1.5G', cpu: 1 }, b: { slots: 1, mem: '1.5G', cpu: 1 } } });
  const mark = path.join(h, 'started');
  const opts = { env: { DIBS_YIELD_GRACE: '2000' } };
  const solver = bg(t, h, ['run', 'a', '--pausable', '-m', 'a solver that never checkpoints', '--', 'sh', '-c', `if [ -f '${mark}' ]; then exit 0; fi; touch '${mark}'; trap "" USR1; ${LOOP}`], { agent: 'solver', ...opts });
  await until(() => leaseOf(h, 'solver')?.pgid);
  const urgent = bg(t, h, ['run', 'b', '-p', 'urgent', '-m', 'prod is down', '--', 'true'], { agent: 'boss', ...opts });
  assert.equal(await urgent.done, 0);
  assert.equal(await solver.done, 0);
  assert.match(flat(solver.err), /didn't exit within 2s of SIGUSR1, so dibs ended it/);
});

test('a job without --pausable is never asked to step aside for memory', { skip: posixOnly('sleep jobs in sh') }, async t => {
  const h = home(t, { budget: '2G', roomyMemFree: 101, resources: { a: { slots: 1, mem: '1.5G', cpu: 1 }, b: { slots: 1, mem: '1.5G', cpu: 1 } } });
  // The machine shows no room: once the solver is measured using next to nothing, the urgent job
  // may start in the gap between its booking and its use when the room is really there, and in
  // the full suite that measurement often lands within the 3 seconds this waits.
  const tight = machine({ memFree: 5 });
  const job = bg(t, h, ['run', 'a', '-m', 'a long job', '--', 'sh', '-c', LOOP], { agent: 'solver', ...tight });
  await until(() => leaseOf(h, 'solver')?.pgid);
  const r = sync(h, ['run', 'b', '-p', 'urgent', '-m', 'prod is down', '--max-wait', '3s', '--', 'true'], { agent: 'boss', ...tight });
  assert.equal(r.code, 75, r.err);
  assert.ok(leaseOf(h, 'solver'), 'still running');
  assert.ok(!events(h).some(e => e.kind === 'yield'));
  job.kill('SIGTERM');
});
