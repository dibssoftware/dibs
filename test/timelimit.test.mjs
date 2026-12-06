// A run's time limit counts from its start, never its wait in line; a wait a
// signal ends (a timeout around dibs, a tool's limit, Ctrl-C) says the command
// never ran and how to get back in line. On 2026-11-28 `timeout 3600 dibs run
// heavy ...` waited its hour behind three solver runs, was killed before it
// started, and printed nothing, so its agent took it for a run that failed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { BIN, tmp, env, sync, bg, track, until, board, flat, posixOnly } from './helpers.mjs';

const CONFIG = { resources: { t: { slots: 1, mem: '0.1G', cpu: 1 } } };
function home(t) {
  const h = tmp(t, 'limit');
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify(CONFIG));
  return h;
}
// Holds t until its gate file appears.
function blocker(t, h) {
  const gate = path.join(h, 'gate');
  const p = bg(t, h, ['run', 't', '-m', 'the job ahead for this check', '--', 'sh', '-c', `while [ ! -f '${gate}' ]; do sleep 0.1; done`], { agent: 'first' });
  p.open = () => fs.writeFileSync(gate, '');
  return p;
}
const held = (h, who) => board(h).held.find(l => l.who === who);
const waiting = (h, who) => board(h).waiting.find(q => q.who === who && q.pid);
const THIN = path.join(path.dirname(BIN), '..', 'src', 'thin.sh');
const hasTimeout = spawnSync('sh', ['-c', 'command -v timeout'], { encoding: 'utf8' }).status === 0;

test('a wait ended by SIGTERM says the command never ran, what was ahead, and the line to rerun, and keeps its place', { skip: posixOnly("Windows has no SIGTERM to catch: kill ends the process outright") }, async t => {
  const h = home(t);
  const first = blocker(t, h);
  await until(() => held(h, 'first'));
  const ran = path.join(h, 'ran');
  const args = ['run', 't', '-m', 'flop timing test for this check', '--wait', '--', 'touch', ran];
  const w = bg(t, h, args, { agent: 'second' });
  await until(() => waiting(h, 'second'));
  const id = waiting(h, 'second').id;
  w.kill('SIGTERM');
  assert.equal(await w.done, 143);
  const said = flat(w.err);
  assert.match(said, new RegExp(`SIGTERM ended this wait \\(#${id}\\) after \\d+s in the queue\\. Your command never ran \\(exit 143\\)\\.`));
  assert.match(said, /It was next in line for t\. #\d+ \(first, "the job ahead for this check"\) was using it\./);
  assert.match(said, /add --time-limit <how long it may run> to dibs run \(it counts from the start\)/);
  assert.match(said, /Your place is kept until .*run the same command again before then: dibs run t -m 'flop timing test for this check' --wait -- touch /);
  // The same command again picks the place back up, number and all.
  const again = bg(t, h, args, { agent: 'second' });
  await until(() => waiting(h, 'second'));
  assert.equal(waiting(h, 'second').id, id);
  first.open();
  assert.equal(await again.done, 0, again.err);
  assert.ok(fs.existsSync(ran));
});

test('a thin waiter ended by SIGTERM says the same, and said "queued" only once', { skip: posixOnly('a thin waiter is a POSIX shell') }, async t => {
  const h = home(t);
  blocker(t, h);
  await until(() => held(h, 'first'));
  const p = track(t, spawn('/bin/sh', [THIN, BIN, 'run', 't', '-m', 'thin wait for this check', '--wait', '--', 'true'], { env: env(h, { agent: 'second' }), stdio: ['ignore', 'pipe', 'pipe'] }));
  p.err = '';
  p.stderr.on('data', d => (p.err += d));
  // Handed to the broker: the place names the shell and carries what it has said.
  const state = () => JSON.parse(fs.readFileSync(path.join(h, 'state.json'), 'utf8'));
  await until(() => state().queue.find(q => q.pid === p.pid)?.wake && p.err.includes('queued for'), 60e3);
  t.after(() => { try { process.kill(state().broker?.pid, 'SIGKILL'); } catch {} });
  const id = state().queue.find(q => q.pid === p.pid).id;
  p.kill('SIGTERM');
  assert.equal(await p.done, 143);
  assert.equal(p.err.match(/queued for/g).length, 1, p.err);
  assert.match(flat(p.err), new RegExp(`SIGTERM ended this wait \\(#${id}\\) after .* Your command never ran \\(exit 143\\)\\. It was next in line for t`));
  const kept = state().queue.find(q => q.id === id);
  assert.ok(kept && !kept.pid && kept.keepUntil > Date.now(), `kept for the same command: ${JSON.stringify(kept)}`);
});

test('--time-limit counts from the start: a job that waited longer than its limit still runs, and is stopped at the limit with 124', async t => {
  const h = home(t);
  const first = blocker(t, h);
  await until(() => held(h, 'first'));
  const job = bg(t, h, ['run', 't', '--time-limit', '2s', '-m', 'limited run for this check', '--', 'sh', '-c', 'echo started; sleep 60'], { agent: 'second' });
  await until(() => waiting(h, 'second'));
  // Longer in line than its whole limit.
  await new Promise(r => setTimeout(r, 2500));
  first.open();
  assert.equal(await job.done, 124, job.err);
  assert.match(job.out, /started/);
  assert.match(flat(job.err), /ran past its --time-limit of 2s \(counted from its start, not the wait\), so dibs is stopping it \(exit 124\)/);
  assert.match(flat(job.err), /"limited run for this check" ran past its --time-limit of 2s and was stopped \(exit 124\) after [2-9]s \(waited \d+s\)\. #\d+/);
  // timeout(1)'s flag is turned away with what to use instead.
  const bad = sync(h, ['run', 't', '--timeout', '1h', '-m', 'limited run for this check', '--', 'true']);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /dibs run has no --timeout\. --time-limit 1h ends the command an hour after it starts/);
});

test('dibs run under timeout(1) warns when it has to wait, and names the --time-limit to use', { skip: posixOnly("Windows' timeout.exe only waits; it isn't timeout(1)") || (!hasTimeout && 'needs timeout(1) on PATH') }, async t => {
  const h = home(t);
  blocker(t, h);
  await until(() => held(h, 'first'));
  const p = track(t, spawn('timeout', ['30', process.execPath, BIN, 'run', 't', '-m', 'wrapped run for this check', '--wait', '--', 'true'], { env: env(h, { agent: 'second' }), stdio: ['ignore', 'pipe', 'pipe'] }));
  p.err = '';
  p.stderr.on('data', d => (p.err += d));
  await until(() => p.err.includes('queued for'));
  assert.match(flat(p.err), /You started dibs under timeout \(30s\), and its clock counts this wait in line too: it can end the job before it ever starts\. Drop the timeout and add --time-limit 30s to dibs run instead/);
  // timeout passes its TERM on to dibs, which says whose clock ran out.
  p.kill('SIGTERM');
  assert.equal(await p.done, 143);
  assert.match(flat(p.err), /It ran under timeout \(30s\), whose clock counted the wait\. Drop the timeout and add --time-limit 30s to dibs run/);
});
