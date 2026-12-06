// The owner's overrides: boost, pause, resume, stop and cap, run through the
// real CLI against real processes, and the gate that keeps agents out of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync as dibs, bg, until, board, alive, wait, allStopped, noneStopped, posixOnly, shPid } from './helpers.mjs';
import { MACHINE, flat, groupTree, allLow, noneLow } from './helpers.mjs';

const CONFIG = { resources: {
  t: { slots: 1, mem: '0.1G', cpu: 1, pausable: true },
  d: { slots: 1, mem: '0.1G', cpu: 1, pausable: false },
} };
function home(t) {
  const h = tmp(t, 'owner');
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify(CONFIG));
  return h;
}
// The person: no terminal under the test runner, so DIBS_OWNER=1, as the Mac app sets it.
const owner = (h, args, env = {}) => dibs(h, args, { agent: 'person', env: { DIBS_OWNER: '1', ...env } });
const held = (h, who) => board(h).held.find(l => l.who === who);
const waiter = (h, who) => board(h).waiting.find(q => q.who === who);
// Its group paused: nothing in it still running. Checking the leader alone missed it on Linux,
// where a loop shell sits in D, not T, while the vfork child the stop caught is stopped (2026-10-25).
const stopped = pgid => allStopped(pgid);

// A job that counts as fast as it can, so a stopped one is easy to see.
function counter(t, h, agent, res, prio = 'normal') {
  const file = path.join(h, `count-${agent}`);
  const p = bg(t, h, ['run', res, '-p', prio, '-m', 'counting for this check', '--', 'sh', '-c', `i=0; while :; do i=$((i+1)); echo $i > '${file}'; sleep 0.05; done`], { agent });
  p.count = () => { try { return Number(fs.readFileSync(file, 'utf8')) || 0; } catch { return 0; } };
  p.lease = () => held(h, agent);
  return p;
}
// Paused: every process in its group stopped. Running: none stopped. Watching
// the counter instead failed under the full suite's load, where a job at
// background priority can go 30 seconds without a core (helpers.mjs).
const paused = p => until(() => allStopped(p.lease()?.pgid), 10e3);
async function runs(p, ms = 30e3) {
  const pgid = p.lease()?.pgid;
  try { await until(() => noneStopped(pgid), ms); return true; } catch { return false; }
}
// Holds t until the gate file appears, so the waiters behind it stay waiting.
function blocker(t, h) {
  const gate = path.join(h, 'gate');
  const p = bg(t, h, ['run', '-m', 'check how dibs handles this', 't', '--', 'sh', '-c', `while [ ! -f '${gate}' ]; do sleep 0.1; done`], { agent: 'first' });
  p.open = () => fs.writeFileSync(gate, '');
  return p;
}

test('boost re-ranks a waiter: the boosted one goes first and the board says the owner did it', async t => {
  const h = home(t);
  const order = path.join(h, 'order');
  const first = blocker(t, h);
  await until(() => held(h, 'first'));
  const early = bg(t, h, ['run', '-m', 'check how dibs handles this', 't', '--', 'sh', '-c', `echo early >> '${order}'`], { agent: 'early' });
  await until(() => waiter(h, 'early'));
  const late = bg(t, h, ['run', '-m', 'check how dibs handles this', 't', '-p', 'low', '--', 'sh', '-c', `echo late >> '${order}'`], { agent: 'late' });
  await until(() => waiter(h, 'late'));
  assert.deepEqual(board(h).waiting.map(q => q.who), ['early', 'late']);
  const id = waiter(h, 'late').id;
  const r = owner(h, ['boost', String(id), 'high']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`#${id} late's t wait: low -> high, now #1 in the queue`));
  assert.deepEqual(board(h).waiting.map(q => q.who), ['late', 'early']);
  assert.equal(waiter(h, 'late').owner.act, 'boost');
  assert.match(dibs(h, ['--detail'], { agent: 'viewer' }).out, new RegExp(`late .*\\[high, boosted by owner.*#${id}`));
  first.open();
  assert.equal(await late.done, 0);
  assert.equal(await early.done, 0);
  assert.deepEqual(fs.readFileSync(order, 'utf8').trim().split('\n'), ['late', 'early']);
  // By agent name, everything of theirs; nothing of theirs: exit 1.
  assert.equal(owner(h, ['boost', 'late', 'idle']).code, 1);
});

test('pausing a job that forks all the time stops every process in it, even one forked as the stop went out', { skip: posixOnly("pausing needs SIGSTOP, which Windows doesn't have") }, async t => {
  // 2026-10-16: a bare SIGSTOP to such a group left a child forked at that moment running in
  // 1 try of 30, so preempt.mjs stops until nothing in the group runs. Through dibs pause the
  // race is rarer still: this passed 3 runs of 3 on 0.0.105. It guards that every process
  // stops, not the race itself.
  const h = home(t);
  const job = bg(t, h, ['run', 't', '-m', 'forking for this check', '--', 'sh', '-c', 'while :; do sleep 3 & sleep 0.005; done'], { agent: 'forks' });
  await until(() => held(h, 'forks')?.pgid);
  const { id, pgid } = held(h, 'forks');
  for (let i = 0; i < 10; i++) {
    assert.equal(owner(h, ['pause', String(id)]).code, 0);
    // On failure, what was still running and whether the pause gave up (cool.log), to tell a missed child from a slow stop.
    await until(() => allStopped(pgid), 10e3).catch(e => { throw new Error(`${e.message}\n${groupTree(pgid)}\ncool.log: ${(() => { try { return fs.readFileSync(path.join(h, 'cool.log'), 'utf8'); } catch { return 'none'; } })()}`); });
    assert.equal(owner(h, ['resume', String(id)]).code, 0);
    await until(() => noneStopped(pgid), 30e3);
  }
  job.kill('SIGTERM');
  await job.done;
});

// What dibs asked of the OS, not when the scheduler got round to it: a process at background
// priority on a loaded machine (load 14-16, 2026-11-04) can go 10 s and more without a core, and
// ps reads its new priority only once it runs. A taskpolicy on PATH that logs each call, then
// runs the real one, shows the job's shell was moved (its children, a sleep forked each
// 0.05 s, take its priority from it, and dibs moves any it catches too).
function taskpolicyLog(t, h) {
  const dir = tmp(t, 'shim');
  const log = path.join(dir, 'calls');
  fs.writeFileSync(path.join(dir, 'taskpolicy'), `#!/bin/sh\necho "$*" >> '${log}'\nexec /usr/sbin/taskpolicy "$@"\n`, { mode: 0o755 });
  return { env: { PATH: `${dir}:${process.env.PATH}` }, calls: () => { try { return fs.readFileSync(log, 'utf8'); } catch { return ''; } } };
}

test('boost of a running low job moves it off background priority, and back', { skip: posixOnly("the test reads priorities by process group with ps -g") }, async t => {
  const h = home(t);
  const job = counter(t, h, 'slow', 't', 'low');
  await until(() => held(h, 'slow')?.pgid);
  assert.equal(held(h, 'slow').background, true, 'a low run starts on background priority');
  const { id, pgid } = held(h, 'slow');
  const shim = taskpolicyLog(t, h);
  const up = owner(h, ['boost', String(id), 'high'], shim.env);
  assert.equal(up.code, 0, up.err);
  assert.match(up.out, /low -> high, moved off background priority/);
  // Linux lets only root raise a priority back up, so there boost says which processes stayed low and why.
  if (process.platform === 'darwin') assert.doesNotMatch(up.out, /couldn't be moved/);
  else if (/couldn't be moved/.test(up.out)) assert.match(up.out, /only root raise a priority/);
  // Really moved, and what it starts from now on with it. Until 2026-11-01 a run started
  // at background priority on macOS stayed there whatever boost said. Linux lets only root raise it.
  if (process.platform === 'darwin') assert.match(shim.calls(), new RegExp(`^-B -p ${pgid}$`, 'm'), `the job's shell (${pgid}) raised\n${shim.calls()}`);
  let l = held(h, 'slow');
  assert.equal(l.prio, 'high');
  assert.equal(l.background, false);
  assert.match(dibs(h, ['--detail'], { agent: 'viewer' }).out, /\[high\]  \[boosted by owner\]/);
  // An urgent waiter can't pause a high job, so it waits instead.
  const urgent = bg(t, h, ['run', 't', '-p', 'urgent', '-m', 'now for this check', '--', 'true'], { agent: 'boss' });
  await until(() => waiter(h, 'boss'));
  assert.equal(held(h, 'slow').pausedAt, undefined);
  assert.equal(await runs(job), true);
  urgent.kill('SIGTERM');
  await urgent.done;
  const down = owner(h, ['boost', String(id), 'idle'], shim.env);
  assert.match(down.out, /high -> idle, moved to background priority .*urgent and high work may now pause it/);
  l = held(h, 'slow');
  assert.equal(l.background, true);
  if (process.platform === 'darwin') assert.match(shim.calls(), new RegExp(`^-b -p ${pgid}$`, 'm'), `the job's shell (${pgid}) lowered\n${shim.calls()}`);
  assert.equal(l.owner.act, 'boost');
  assert.match(dibs(h, ['--detail'], { agent: 'viewer' }).out, /\[idle\]  \[lowered by owner\]/);
});

test('the owner pauses a running job of any priority and resumes it, and its agent is told both', { skip: posixOnly("pausing needs SIGSTOP, which Windows doesn't have") }, async t => {
  const h = home(t);
  const job = counter(t, h, 'busy', 't', 'normal');
  await until(() => held(h, 'busy')?.pgid);
  const { id, pgid } = held(h, 'busy');
  const r = owner(h, ['pause', String(id)]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /paused #\d+ busy's t run/);
  assert.ok(stopped(pgid));
  await paused(job);
  assert.match(dibs(h, ['--detail'], { agent: 'viewer' }).out, /\[paused by owner\]/);
  assert.match(dibs(h, [], { agent: 'viewer' }).out, /^t {6}busy \(#\d+\) is using it, time left unknown \(paused by the person at this machine\)$/m);
  await until(() => /the owner \(the person at this machine\) paused your job/.test(job.err));
  // Said plainly (#16590 found "timeouts may fire on resume" ambiguous): what stopped, and what to check after.
  assert.match(job.err.replace(/\n\s*/g, ' '), /Its processes were stopped \(SIGSTOP\) and continue where they were when it resumes\. Anything waiting on a server meanwhile .* may have timed out on the far side: check its output for timeouts\./);
  assert.match(owner(h, ['pause', String(id)]).out, /already paused by you/);
  // A pause that only lasts as long as its lease: a later state change mustn't drop it.
  assert.equal(owner(h, ['cap', 'nobody', 'low']).code, 0);
  assert.ok(held(h, 'busy').pausedAt);
  const back = owner(h, ['resume', String(id)]);
  assert.equal(back.code, 0, back.err);
  assert.match(back.out, /resumed #\d+ busy's t run/);
  await until(() => noneStopped(pgid));
  assert.equal(held(h, 'busy').pausedAt, undefined);
  await until(() => /resumed your job/.test(job.err));
  assert.equal(owner(h, ['resume', String(id)]).code, 1, 'nothing left to resume');
});

test('a resource marked pausable: false is not paused without --force, and the refusal says why', { skip: posixOnly("pausing needs SIGSTOP, which Windows doesn't have") }, async t => {
  const h = home(t);
  const job = counter(t, h, 'ship', 'd', 'low');
  await until(() => held(h, 'ship')?.pgid);
  const { id, pgid } = held(h, 'ship');
  const r = owner(h, ['pause', String(id)]);
  assert.equal(r.code, 2);
  assert.match(r.err, /d is marked pausable: false: .*can time out .*Nothing changed\. dibs pause \d+ --force freezes it anyway/);
  assert.equal(stopped(pgid), false);
  assert.equal(await runs(job), true);
  assert.equal(owner(h, ['pause', String(id), '--force']).code, 0);
  // The stop lands as the signal is handled; ps can show it a moment later on a busy machine.
  await until(() => stopped(pgid));
  assert.equal(owner(h, ['resume', String(id)]).code, 0);
  await until(() => noneStopped(pgid));
});

test('stop kills the whole tree like a crash, and the agent sees "stopped by the owner"', { skip: posixOnly("pausing needs SIGSTOP, which Windows doesn't have") }, async t => {
  const h = home(t);
  const kid = path.join(h, 'kid');
  const job = bg(t, h, ['run', '-m', 'check how dibs handles this', 't', '--', 'sh', '-c', `sleep 300 & echo ${shPid('$!')} > '${kid}'; wait`], { agent: 'runaway' });
  await until(() => held(h, 'runaway')?.pgid && fs.existsSync(kid) && fs.readFileSync(kid, 'utf8').trim());
  const child = Number(fs.readFileSync(kid, 'utf8'));
  const { id } = held(h, 'runaway');
  // Paused first: a stopped tree must die too.
  assert.equal(owner(h, ['pause', String(id)]).code, 0);
  const r = owner(h, ['stop', String(id)]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /stopped #\d+ runaway's t run and killed its processes/);
  assert.equal(await job.done, 137);
  assert.match(job.err, /stopped by the owner/);
  await until(() => !alive(child));
  assert.equal(held(h, 'runaway'), undefined, 'the lease is gone');
  // A waiter is taken out of line, and its command never runs.
  const first = blocker(t, h);
  await until(() => held(h, 'first'));
  const ran = path.join(h, 'ran');
  const w = bg(t, h, ['run', '-m', 'check how dibs handles this', 't', '--', 'touch', ran], { agent: 'queued' });
  await until(() => waiter(h, 'queued'));
  assert.match(owner(h, ['stop', String(waiter(h, 'queued').id)]).out, /took #\d+ queued out of line/);
  assert.equal(await w.done, 143);
  assert.match(flat(w.err), /stopped by the owner \(the person at this machine\) on purpose \(dibs stop\)\. This was taken out of line and your command did not run\. Find out why before trying again/);
  first.open();
  await first.done;
  assert.equal(fs.existsSync(ran), false);
  assert.equal(owner(h, ['stop', '9999']).code, 1);
});

test('cap holds an agent at a priority: its waiters now and its new requests, until off', async t => {
  const h = home(t);
  const first = blocker(t, h);
  await until(() => held(h, 'first'));
  const old = bg(t, h, ['run', 't', '-p', 'urgent', '-m', 'everything is urgent', '--', 'true'], { agent: 'pushy' });
  await until(() => waiter(h, 'pushy'));
  const r = owner(h, ['cap', 'pushy', 'low']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /pushy's work now waits and runs at low or below/);
  assert.match(r.out, /#\d+ pushy's t wait: urgent -> low/);
  assert.equal(waiter(h, 'pushy').prio, 'low');
  // A new request from the same agent waits at the cap, and is told.
  const fresh = bg(t, h, ['run', 't', '-p', 'high', '-m', 'also urgent for this check', '--', 'true'], { agent: 'pushy', env: { DIBS_AS: 'two' } });
  await until(() => board(h).waiting.filter(q => q.who === 'pushy').length === 2);
  await until(() => /the person at this machine capped pushy's work at low priority, so this waits and runs at low, not high/.test(fresh.err));
  assert.ok(board(h).waiting.filter(q => q.who === 'pushy').every(q => q.prio === 'low' && q.owner.act === 'cap'));
  const calm = bg(t, h, ['run', '-m', 'check how dibs handles this', 't', '--', 'true'], { agent: 'calm' });
  await until(() => waiter(h, 'calm'));
  assert.equal(board(h).waiting[0].who, 'calm', 'a normal request arriving later goes ahead of the capped ones');
  const text = dibs(h, ['--detail'], { agent: 'viewer' }).out;
  assert.match(text, /pushy .*\[low, capped low by owner/);
  assert.match(text, /^capped: pushy at low$/m);
  assert.match(dibs(h, [], { agent: 'viewer' }).out, /^Capped {9}pushy, at low priority, by the person at this machine$/m);
  const off = owner(h, ['cap', 'pushy', 'off']);
  assert.match(off.out, /took the low cap off pushy/);
  assert.deepEqual(board(h).waiting.filter(q => q.who === 'pushy').map(q => q.prio).sort(), ['high', 'urgent']);
  assert.deepEqual(board(h).caps, {});
  first.open();
  for (const p of [first, old, fresh, calm]) assert.equal(await p.done, 0);
});

// Agents may override any job, as the person can (0.0.110). An agent here is
// a call with CLAUDECODE set; its name is its DIBS_AGENT.
const agent = (h, who, args) => dibs(h, args, { agent: who, env: { CLAUDECODE: '1' } });
const events = h => JSON.parse(dibs(h, ['history', '--json'], { agent: 'viewer' }).out).events.filter(e => e.kind === 'override');

test("an agent boosts, pauses, resumes and stops another session's job; the board, the job's agent and the log name it", { skip: posixOnly("pausing needs SIGSTOP, which Windows doesn't have") }, async t => {
  const h = home(t);
  const job = counter(t, h, 'theirs', 't', 'low');
  // On record is enough. Its first count isn't: at background priority, under load, it can go 30 s and more without a core (2026-11-01).
  await until(() => held(h, 'theirs')?.pgid);
  const { id, pgid } = held(h, 'theirs');
  // High and urgent need a reason everyone sees.
  const bare = agent(h, 'helper', ['boost', String(id), 'high']);
  assert.equal(bare.code, 2);
  assert.match(bare.err, /high needs a reason everyone can see: dibs boost \d+ high -m "why"\. Nothing changed\./);
  assert.equal(agent(h, 'helper', ['boost', String(id), 'high', '-m', 'the release waits on it', '--owner', 'theirs']).code, 0);
  assert.match(dibs(h, ['--detail'], { agent: 'viewer' }).out, /\[high\]  \[boosted by helper: the release waits on it\]/);
  assert.equal(agent(h, 'helper', ['pause', String(id), '--owner', 'theirs']).code, 0);
  await until(() => stopped(pgid));
  assert.match(dibs(h, ['--detail'], { agent: 'viewer' }).out, /\[paused by helper\]/);
  await until(() => /helper paused your job \(dibs pause \d+\)/.test(job.err));
  assert.equal(agent(h, 'helper', ['resume', String(id), '--owner', 'theirs']).code, 0);
  await until(() => noneStopped(pgid));
  assert.equal(agent(h, 'helper', ['stop', String(id), '--owner', 'theirs']).code, 0);
  assert.equal(await job.done, 137);
  assert.match(job.err, /stopped by helper on purpose \(dibs stop\).*Find out why before running it again/);
  assert.deepEqual(events(h).map(e => [e.act, e.who, e.by, e.byAgent]),
    [['boost', 'theirs', 'helper', true], ['pause', 'theirs', 'helper', true], ['resume', 'theirs', 'helper', true], ['stop', 'theirs', 'helper', true]]);
  assert.equal(events(h)[0].reason, 'the release waits on it');
});

test("an agent's urgent gets what the person's does: past memory pressure, and pausing another session's low run", { skip: posixOnly("pausing needs SIGSTOP, which Windows doesn't have") }, async t => {
  const h = home(t);
  counter(t, h, 'theirs', 't', 'low');
  // On record is enough to be paused. Its first count isn't: at background priority, under
  // load, it can go 30 s and more without a core (2026-11-01).
  await until(() => held(h, 'theirs')?.pgid);
  const ran = path.join(h, 'ran');
  const me = bg(t, h, ['run', 't', '-p', 'urgent', '-m', 'broken build for this check', '--', 'touch', ran], { agent: 'me', env: { CLAUDECODE: '1' } });
  await until(() => fs.existsSync(ran));
  assert.equal(await me.done, 0);
  // Under memory pressure, an agent's urgent asked for with -p starts on top of what runs.
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify({ resources: { two: { slots: 2, mem: '0.1G', cpu: 1 } } }));
  const pressure = { CLAUDECODE: '1', DIBS_FAKE_MACHINE: JSON.stringify({ ...MACHINE, vmPressure: 2 }) };
  const gate = path.join(h, 'gate');
  const first = bg(t, h, ['run', '-m', 'check how dibs handles this', 'two', '--', 'sh', '-c', `while [ ! -f '${gate}' ]; do sleep 0.1; done`], { agent: 'first' });
  await until(() => held(h, 'first'));
  const ran2 = path.join(h, 'ran2');
  const urgent = bg(t, h, ['run', 'two', '-p', 'urgent', '-m', 'person waiting for this check', '--', 'touch', ran2], { agent: 'me', env: pressure });
  await until(() => fs.existsSync(ran2));
  assert.equal(await urgent.done, 0);
  fs.writeFileSync(gate, '');
  assert.equal(await first.done, 0);
});

test('stop, pause and resume take -m: the job\'s agent hears the reason, and the history keeps it', { skip: posixOnly("pausing needs SIGSTOP, which Windows doesn't have") }, async t => {
  const h = home(t);
  const job = counter(t, h, 'stuck', 't', 'normal');
  await until(() => held(h, 'stuck')?.pgid && job.count() > 0);
  const { id, pgid } = held(h, 'stuck');
  assert.equal(owner(h, ['pause', String(id), '-m', 'checking its logs']).code, 0);
  await until(() => /paused your job \(dibs pause \d+\): "checking its logs"/.test(job.err));
  assert.equal(owner(h, ['resume', String(id), '-m', 'logs look fine']).code, 0);
  await until(() => noneStopped(pgid));
  await until(() => /resumed your job after .* paused: "logs look fine"/.test(job.err));
  const r = owner(h, ['stop', String(id), '-m', 'asked 12G of an 11G budget']);
  assert.equal(r.code, 0, r.err);
  assert.equal(await job.done, 137);
  assert.match(flat(job.err), /stopped by the owner \(the person at this machine\) on purpose \(dibs stop\): "asked 12G of an 11G budget"\. This job was ended/);
  const ev = JSON.parse(dibs(h, ['history', '--json'], { agent: 'viewer' }).out).events.filter(e => e.kind === 'override');
  assert.deepEqual(ev.map(e => [e.act, e.reason]), [['pause', 'checking its logs'], ['resume', 'logs look fine'], ['stop', 'asked 12G of an 11G budget']]);
});

// 2026-10-19: an agent boosted #10167 and only learned from the output whose job it was. Every
// answer names whose job it is first. --owner, once required on another's job, guarded nothing
// (any agent could pass what dibs printed): since 2026-11-29 it's taken and ignored.
const asAgent = (h, agent, args, env = {}) => dibs(h, args, { agent, env: { AI_AGENT: '1', ...env } });
test("an agent boosts, pauses and resumes a job that isn't its own with no --owner, and the first line says whose it is", { skip: posixOnly("pausing needs SIGSTOP, which Windows doesn't have") }, async t => {
  const h = home(t);
  const job = counter(t, h, 'bob', 't');
  await until(() => held(h, 'bob')?.pgid);
  const id = String(held(h, 'bob').id);
  const yes = asAgent(h, 'alice', ['boost', id, 'high', '-m', 'person waiting']);
  assert.equal(yes.code, 0, yes.err);
  assert.equal(yes.out.split('\n')[0], `boosting #${id}: bob t 'counting for this check'`);
  assert.equal(held(h, 'bob').prio, 'high');
  const p = asAgent(h, 'alice', ['pause', id]);
  assert.equal(p.code, 0, p.err);
  assert.equal(p.out.split('\n')[0], `pausing #${id}: bob t 'counting for this check'`);
  // An old caller's --owner, right or wrong, changes nothing.
  assert.equal(asAgent(h, 'alice', ['resume', id, '--owner', 'carol']).code, 0);
  assert.equal(asAgent(h, 'bob', ['boost', id, 'low']).code, 0);
  const person = owner(h, ['boost', id, 'normal']);
  assert.equal(person.code, 0, person.err);
  assert.equal(person.out.split('\n')[0], `boosting #${id}: bob t 'counting for this check'`);
  job.kill('SIGTERM');
  await job.done;
});

test("one crew member of a session acts on another's job, and the session's main agent on its subagent's, with no --owner", async t => {
  const h = home(t);
  const job = bg(t, h, ['run', 't', '-m', 'crew job for this check', '--', 'sh', '-c', 'while :; do sleep 0.2; done'], { agent: 'crew', env: { DIBS_AS: 'fix-a' } });
  await until(() => held(h, 'crew')?.pgid);
  const id = String(held(h, 'crew').id);
  const sibling = asAgent(h, 'crew', ['boost', id, 'low'], { DIBS_AS: 'fix-b' });
  assert.equal(sibling.code, 0, sibling.err);
  assert.equal(sibling.out.split('\n')[0], `boosting #${id}: crew/fix-a t 'crew job for this check'`);
  // 2026-11-29: alex-d5 was refused on alex-d5/web-launch's job. Its words find it too.
  const main = asAgent(h, 'crew', ['stop', 'crew', 'job']);
  assert.equal(main.code, 0, main.err);
  assert.match(main.out, new RegExp(`stopped #${id} crew \\(fix-a\\)'s t run`));
  await job.done;
});

// 2026-11-28: an agent dug a job number out of raw data to stop its own job, then was refused
// until it proved whose it was. A bare dibs stop lists your jobs; a number stops anyone's.
test('dibs stop lists your jobs with their numbers, and stops by number, by words or all of yours', async t => {
  const h = home(t);
  const loop = 'while :; do sleep 0.2; done';
  const mine1 = bg(t, h, ['run', 't', '-m', 'flop timing test for this check', '--', 'sh', '-c', loop], { agent: 'me', env: { AI_AGENT: '1' } });
  await until(() => held(h, 'me'));
  const mine2 = bg(t, h, ['run', 't', '-m', 'river timing test for this check', '--', 'sh', '-c', loop], { agent: 'me', env: { AI_AGENT: '1' } });
  await until(() => waiter(h, 'me'));
  const [run1, wait2] = [held(h, 'me').id, waiter(h, 'me').id];
  const list = asAgent(h, 'me', ['stop']);
  assert.equal(list.code, 0, list.err);
  assert.match(list.out, new RegExp(`#${run1}  running  t  me  "flop timing test for this check"`));
  assert.match(list.out, new RegExp(`#${wait2}  waiting  t  me  "river timing test for this check"`));
  assert.match(list.out, new RegExp(`Stop one: dibs stop ${run1}; all of yours: dibs stop mine`));
  // Words matching two of yours stop neither, and say which numbers to pick from.
  const both = asAgent(h, 'me', ['stop', 'timing', 'test']);
  assert.equal(both.code, 2);
  assert.match(both.out, /2 of your jobs match "timing test"/);
  // Words never pick another agent's job.
  const theirs = asAgent(h, 'other', ['stop', 'river', 'timing']);
  assert.equal(theirs.code, 1);
  assert.match(flat(theirs.err), new RegExp(`words only pick from your own jobs\\. To stop one of these, give its number: dibs stop ${wait2}`));
  assert.ok(waiter(h, 'me'));
  // Words matching one of yours stop it.
  const one = asAgent(h, 'me', ['stop', 'river', 'timing']);
  assert.equal(one.code, 0, one.err);
  assert.match(one.out, new RegExp(`took #${wait2} me out of line for t`));
  assert.equal(await mine2.done, 143);
  // mine: all of yours.
  const all = asAgent(h, 'me', ['stop', 'mine']);
  assert.equal(all.code, 0, all.err);
  assert.match(all.out, new RegExp(`stopped #${run1} me's t run`));
  // Killed: 128 + SIGKILL on macOS and Linux; Windows' taskkill leaves exit 1.
  const killed = process.platform === 'win32' ? 1 : 137;
  assert.equal(await mine1.done, killed);
  // A number that already ended says how and when.
  const late = asAgent(h, 'me', ['stop', String(run1)]);
  assert.equal(late.code, 1);
  assert.match(flat(late.err), new RegExp(`#${run1} \\(me's "flop timing test for this check"\\) already ended \\d+s ago, at .*: it ended with exit ${killed}, after me stopped it\\. Nothing to stop\\.`));
  assert.match(asAgent(h, 'me', ['stop']).out, /You have no running or waiting jobs/);
});

test("an agent stops another agent's job by number with no --owner: the history names it, and the job's agent is told", { skip: posixOnly('a hold here is released by its session, and the run killed by group') }, async t => {
  const h = home(t);
  const job = counter(t, h, 'bob', 't');
  await until(() => held(h, 'bob')?.pgid);
  const id = String(held(h, 'bob').id);
  const r = asAgent(h, 'alice', ['stop', id, '-m', 'it holds the slot the release needs']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.split('\n')[0], `stopping #${id}: bob t 'counting for this check'`);
  assert.equal(await job.done, 137);
  assert.match(flat(job.err), /stopped by alice on purpose \(dibs stop\): "it holds the slot the release needs"/);
  const ev = events(h).filter(e => e.act === 'stop');
  assert.deepEqual(ev.map(e => [e.who, e.by, e.byAgent, e.reason]), [['bob', 'alice', true, 'it holds the slot the release needs']]);
  const told = JSON.parse(fs.readFileSync(path.join(h, 'messages.json'), 'utf8')).messages.filter(m => m.kind === 'notice' && m.once === `stop:#${id}`);
  assert.equal(told.length, 1);
  assert.equal(told[0].to, 'bob');
  assert.match(told[0].text, new RegExp(`alice stopped your job #${id} and killed its processes \\("counting for this check"\\) with dibs stop: "it holds the slot the release needs"`));
});

// alex-3b, 2026-11-03: `dibs boost 17727 --owner X -m "..."` was a usage error, the priority being positional.
test('dibs boost takes its words in any order, a reason with no priority means high, and none at all says what is missing', async t => {
  const h = home(t);
  blocker(t, h);
  await until(() => held(h, 'first'));
  bg(t, h, ['run', '-m', 'check how dibs handles this', 't', '-p', 'low', '--', 'true'], { agent: 'slow' });
  await until(() => waiter(h, 'slow'));
  const id = String(waiter(h, 'slow').id);

  const bare = owner(h, ['boost', id]);
  assert.equal(bare.code, 2);
  assert.match(bare.err, /boost \d+ to what\? Name a priority: dibs boost \d+ high -m "why"/);
  const r = owner(h, ['boost', '-m', 'the person is waiting on it', id]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /no priority given, so #\d+ goes to high/);
  assert.equal(waiter(h, 'slow').prio, 'high');
  assert.equal(owner(h, ['boost', 'normal', id]).code, 0, 'the priority first reads the same');
  assert.equal(waiter(h, 'slow').prio, 'normal');
});
