// Agents and the person working together: one message to every agent, holding every new job
// for a while (dibs halt), asking another agent and waiting for its answer (dibs tell --wait),
// and handing work over (dibs handoff). Hooks run as Claude Code runs them, against throwaway
// DIBS_HOMEs and sessions folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, env, sync, bg, until, board, track, flat, HOOK } from './helpers.mjs';

const owner = { env: { DIBS_OWNER: '1' } };
// An agent's call: from inside a Claude Code session when one is named, else from outside one.
const as = session => ({ env: { AI_AGENT: '1', ...(session && { CLAUDE_CODE_SESSION_ID: session }) } });

// A DIBS_HOME plus a Claude Code sessions folder, so names resolve to sessions.
function setup(t, sessions = []) {
  const home = tmp(t, 'together');
  const dir = path.join(home, 'sessions');
  fs.mkdirSync(dir);
  for (const x of sessions) fs.writeFileSync(path.join(dir, `${x.pid}.json`), JSON.stringify(x));
  const opts = (o = {}) => ({ ...o, env: { DIBS_SESSIONS: dir, ...o.env } });
  return { home, dir, opts };
}
const dibs = (w, agent, args, o = {}) => sync(w.home, args, w.opts({ agent, ...o }));
const later = (t, w, agent, args, o = {}) => bg(t, w.home, args, w.opts({ agent, ...o }));

function hook(w, input) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env: env(w.home, w.opts()), encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
const bash = session => ({ session_id: session, cwd: '/work/app', hook_event_name: 'PreToolUse', tool_name: 'Bash', permission_mode: 'default', tool_input: { command: 'ls' } });
const told = (w, session) => hook(w, bash(session))?.hookSpecificOutput?.additionalContext || '';

// A pid that was alive a moment ago and isn't now.
const deadPid = () => Number(spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim());
// When a session that has ended began: its number may be something else's by now, which started later.
const HOUR_AGO = () => Date.now() - 36e5;
// A process that lives until the test ends or kills it, to stand for an agent session.
const session = t => track(t, spawn('sleep', ['120'], { stdio: 'ignore' }));

const events = home => { try { return fs.readFileSync(path.join(home, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
const overrides = (home, act) => events(home).filter(e => e.kind === 'override' && e.act === act);

test('dibs tell --all reaches every running agent once, signed by the agent that sent it, never the sender or an ended session', t => {
  const w = setup(t, [{ pid: process.pid, sessionId: 'sess-a', name: 'web-app' }, { pid: process.ppid, sessionId: 'sess-b', name: 'api', status: 'busy' },
    { pid: deadPid(), sessionId: 'sess-c', name: 'old-app', startedAt: HOUR_AGO() }]);
  const r = dibs(w, 'web-app', ['tell', '--all', 'hold off on deploys until 15:00'], as('sess-a'));
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Sent to 1 agent: api\.$/m);
  assert.match(told(w, 'sess-b'), /\nMessage from web-app \(another agent, not the person\) to every agent: hold off on deploys until 15:00\nTo answer web-app, run: dibs say --to web-app/);
  assert.equal(told(w, 'sess-b'), '', 'once');
  assert.equal(told(w, 'sess-a'), '', 'not to the agent that sent it');
  assert.equal(told(w, 'sess-c'), '', 'not to a session that has ended');

  const p = dibs(w, 'person', ['tell', '--all', 'lunch break, back at 1'], owner);
  assert.equal(p.code, 0, p.err);
  assert.match(p.out, /^Sent to 2 agents: (web-app, api|api, web-app)\./m);
  assert.match(told(w, 'sess-a'), /\nUnsigned message from this Mac to every agent, said to be from the person: lunch break, back at 1\n/);
  assert.deepEqual(overrides(w.home, 'tell').filter(e => e.to === 'everyone').map(e => [e.by, e.agents]), [['web-app', 1], ['the person', 2]]);
  assert.equal(dibs(w, 'person', ['tell', '--all', 'x', '--wait', '1m'], owner).code, 2, '--wait is for one agent');
});

test('a message to everyone wakes an agent outside Claude Code that is listening, and with nobody running nobody gets it (exit 1)', async t => {
  const w = setup(t);
  const none = dibs(w, 'person', ['tell', '--all', 'anyone?'], owner);
  assert.equal(none.code, 1);
  assert.match(none.err, /no agent is running here now/);
  const ear = later(t, w, 'codex-x', ['listen']);
  await until(() => board(w.home, w.opts()).listening.includes('codex-x'));
  const r = dibs(w, 'person', ['tell', '--all', 'the staging database is back'], owner);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Sent to 1 agent: codex-x\./);
  assert.equal(await ear.done, 0, ear.err);
  assert.match(ear.out, /Unsigned message from this Mac to every agent, said to be from the person: the staging database is back/);
});

test('dibs halt holds every new job until it is lifted, lets running jobs go on, tells every running agent once, and names who did it', async t => {
  const w = setup(t, [{ pid: process.pid, sessionId: 'sess-a', name: 'web-app' }]);
  const running = later(t, w, 'a1', ['run', 'test', '-m', 'long suite for this check', '--', 'sleep', '60']);
  await until(() => board(w.home, w.opts()).held.some(l => l.purpose === 'long suite for this check'));

  const bare = dibs(w, 'lead', ['halt', '--for', '10m'], as());
  assert.equal(bare.code, 2, 'an agent says why');
  assert.match(bare.err, /say why with -m/);
  const r = dibs(w, 'lead', ['halt', '--for', '10m', '-m', 'restarting the mini'], as());
  assert.equal(r.code, 0, r.err);
  // 9m59s when a slow machine takes a second between setting the halt and saying so. Windows CI has taken two.
  assert.match(flat(r.out), /^No new dibs job starts on this machine until .+ \(set by lead: "restarting the mini"\)\. That's (?:10m00s|9m5\ds) from now\. Jobs already running go on\.\nSent to 1 agent: web-app\./);
  assert.match(told(w, 'sess-a'), /Message from lead \(another agent, not the person\) to every agent: No new dibs job starts on this machine until .+ \(set by lead: "restarting the mini"\)\. Jobs already running go on\./);

  const refused = dibs(w, 'a2', ['run', '-m', 'check how dibs handles this', 'test', '--no-wait', '--', 'true']);
  assert.equal(refused.code, 75);
  assert.match(flat(refused.err), /the hold on new jobs to lift \(until .+, set by lead: "restarting the mini"\)/);
  const waiting = later(t, w, 'a2', ['run', 'test', '-m', 'after the hold', '--', 'echo', 'started']);
  await until(() => board(w.home, w.opts()).waiting.some(q => q.purpose === 'after the hold' && /held by lead until/.test(q.blocked || '')));
  const b = board(w.home, w.opts());
  assert.equal(b.halt.by, 'lead');
  assert.equal(b.halt.reason, 'restarting the mini');
  assert.ok(b.held.some(l => l.purpose === 'long suite for this check'), 'a running job goes on');
  assert.match(flat(dibs(w, 'viewer', []).out), /No new dibs job starts until .+ \(set by lead: "restarting the mini"\)\. Running jobs go on\. Lift it: dibs halt off/);
  assert.equal(running.exitCode, null);

  const off = dibs(w, 'person', ['halt', 'off'], owner);
  assert.equal(off.code, 0, off.err);
  assert.match(off.out, /^Lifted: new jobs start again\. Sent to 1 agent: web-app\./);
  assert.equal(await waiting.done, 0, waiting.err);
  assert.match(waiting.out, /started/);
  assert.match(told(w, 'sess-a'), /The hold on new dibs jobs is lifted \(by the person\)/);
  assert.equal(board(w.home, w.opts()).halt, null);
  assert.equal(dibs(w, 'person', ['halt', 'off'], owner).code, 1, 'nothing left to lift');
  assert.deepEqual(overrides(w.home, 'halt').map(e => [e.by, e.reason]), [['lead', 'restarting the mini']]);
  assert.deepEqual(overrides(w.home, 'halt off').map(e => e.by), ['the person']);
});

test('a halt lifts itself at its time: a job waiting on it starts then, with nobody lifting it', async t => {
  const w = setup(t);
  const at = Date.now();
  // The person may skip the reason.
  assert.equal(dibs(w, 'person', ['halt', '--for', '4s'], owner).code, 0);
  const p = later(t, w, 'a1', ['run', '-m', 'check how dibs handles this', 'test', '--', 'echo', 'ran']);
  await until(() => p.exitCode !== null || board(w.home, w.opts()).waiting.length > 0);
  assert.equal(p.exitCode, null, 'it waited for the halt');
  assert.equal(await p.done, 0, p.err);
  assert.ok(Date.now() - at >= 3500, 'not before its time');
  assert.match(dibs(w, 'viewer', ['halt']).out, /^No hold on new jobs\./);
});

test('an agent asks another and waits: the answer comes back to the asker alone, printed once', async t => {
  const w = setup(t, [{ pid: process.pid, sessionId: 'sess-a', name: 'web-app' }]);
  const asker = later(t, w, 'lead', ['tell', 'web-app', 'is staging up?', '--wait', '1m'], as());
  let ctx = '';
  await until(() => (ctx = told(w, 'sess-a')));
  assert.match(ctx, /\nMessage from lead \(another agent, not the person\): is staging up\?\nlead is waiting for your answer until [^.]+\. Answer: dibs say --to lead "\.\.\."$/);
  const reply = dibs(w, 'web-app', ['say', '--to', 'lead', 'yes, since 3:10'], as('sess-a'));
  assert.equal(reply.code, 0, reply.err);
  assert.match(reply.out, /it's waiting for this answer \(dibs tell --wait\), so it gets it now/);
  assert.equal(await asker.done, 0, asker.err);
  assert.equal(asker.out, 'yes, since 3:10\n', 'only the answer on stdout');
  assert.match(asker.err, /^queued for web-app: it gets it with its next tool call/);
  assert.doesNotMatch(dibs(w, 'lead', ['why'], as()).err, /since 3:10/, 'not handed over a second time');
});

test('an idle agent running dibs listen hears the question and how to answer it, and the waiting asker gets its answer', async t => {
  const w = setup(t, [{ pid: process.pid, sessionId: 'sess-a', name: 'web-app', status: 'idle' }]);
  const ear = later(t, w, 'web-app', ['listen'], as('sess-a'));
  await until(() => board(w.home, w.opts()).listening.includes('web-app'));
  const asker = later(t, w, 'lead', ['tell', 'web-app', 'which port is the API on?', '--wait', '1m'], as());
  assert.equal(await ear.done, 0, ear.err);
  assert.match(ear.out, /Message from lead \(another agent, not the person\): which port is the API on\?\nlead is waiting for your answer/);
  assert.equal(dibs(w, 'web-app', ['tell', 'lead', '7421'], as('sess-a')).code, 0);
  assert.equal(await asker.done, 0, asker.err);
  assert.equal(asker.out.trim(), '7421');
});

test('no answer in time: exit 75, and an answer that comes later reaches the asker like any message', t => {
  // old-app's number belongs to something else now, that started long after it did.
  const w = setup(t, [{ pid: process.pid, sessionId: 'sess-a', name: 'web-app' }, { pid: session(t).pid, sessionId: 'sess-c', name: 'old-app', startedAt: HOUR_AGO() }]);
  const r = dibs(w, 'lead', ['tell', 'web-app', 'still there?', '--wait', '2s'], as());
  assert.equal(r.code, 75);
  assert.match(r.err, /no answer from web-app in 2s \(exit 75\)\. Your message is still waiting for them/);
  assert.equal(dibs(w, 'web-app', ['say', '--to', 'lead', 'yes, sorry'], as('sess-a')).code, 0);
  assert.match(dibs(w, 'lead', ['why'], as()).err, /Message from web-app \(another agent, not the person\): yes, sorry/);
  const gone = dibs(w, 'lead', ['tell', 'old-app', 'anyone?', '--wait', '1m'], as());
  assert.equal(gone.code, 75, 'nobody is there to answer');
  assert.match(gone.err, /old-app's session has ended, so nobody is there to answer/);
});

test('a handoff to a named agent: it hears it, only it may take it, and the sender hears when it is taken and done, with the note', t => {
  const w = setup(t, [{ pid: process.pid, sessionId: 'sess-a', name: 'web-app' }, { pid: process.ppid, sessionId: 'sess-b', name: 'api' }]);
  const r = dibs(w, 'lead', ['handoff', 'update the API docs', '--to', 'web-app', '-m', 'the /v2 routes changed'], as());
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^w1 is handed to web-app: it gets it with its next tool call/);
  assert.match(told(w, 'sess-a'), /Message from lead \(another agent, not the person\): Handoff w1 for you: "update the API docs"\. the \/v2 routes changed\n  Take it: dibs handoff take w1\./);
  assert.deepEqual(board(w.home, w.opts()).handoffs.map(x => [x.id, x.state, x.from, x.to]), [['w1', 'open', 'lead', 'web-app']]);
  assert.match(dibs(w, 'viewer', []).out, /Work +w1 "update the API docs" +for web-app, from lead/);

  const other = dibs(w, 'api', ['handoff', 'take', 'w1'], as('sess-b'));
  assert.equal(other.code, 1);
  assert.match(other.err, /w1 is handed to web-app, not you/);
  const take = dibs(w, 'web-app', ['handoff', 'take', 'w1'], as('sess-a'));
  assert.equal(take.code, 0, take.err);
  assert.match(take.out, /^w1 is yours: "update the API docs"\nthe \/v2 routes changed\nFrom lead/);
  assert.match(dibs(w, 'lead', ['why'], as()).err, /web-app took your handoff w1 \("update the API docs"\)/);
  assert.match(dibs(w, 'viewer', []).out, /w1 "update the API docs" +web-app has it, since just now/);

  assert.equal(dibs(w, 'web-app', ['handoff', 'done', 'w1', 'updated 4 pages'], as('sess-a')).code, 0);
  assert.match(dibs(w, 'lead', ['why'], as()).err, /web-app finished your handoff w1 \("update the API docs"\)\. Their note: updated 4 pages/);
  assert.deepEqual(board(w.home, w.opts()).handoffs, []);
  const all = JSON.parse(dibs(w, 'viewer', ['handoff', 'list', '--all', '--json']).out).handoffs;
  assert.deepEqual(all.map(x => [x.id, x.state, x.taker, x.note]), [['w1', 'done', 'web-app', 'updated 4 pages']]);
  assert.equal(dibs(w, 'web-app', ['handoff', 'done', 'w1'], as('sess-a')).code, 1, 'already done');

  const none = dibs(w, 'lead', ['handoff', 'x', '--to', 'nobody-here'], as());
  assert.equal(none.code, 1);
  assert.match(none.err, /no agent called nobody-here/);
  assert.equal(JSON.parse(dibs(w, 'viewer', ['handoff', 'list', '--all', '--json']).out).handoffs.length, 1, 'nothing made for nobody');
  assert.deepEqual(overrides(w.home, 'handoff').map(e => e.by), ['lead']);
});

test("a handoff for anyone goes to the first agent that takes it, opens again when its taker's session ends or it's given back, and the sender is told", async t => {
  const b = session(t);
  const w = setup(t, [{ pid: process.pid, sessionId: 'sess-a', name: 'web-app' }, { pid: b.pid, sessionId: 'sess-b', name: 'api' }]);
  // Work for anyone goes to agents on its maker's project (dibs project).
  for (const [who, sess] of [['lead'], ['web-app', 'sess-a'], ['api', 'sess-b']]) assert.equal(dibs(w, who, ['project', 'shop'], as(sess)).code, 0);
  const r = dibs(w, 'lead', ['handoff', 'rerun the flaky suite'], as());
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^w1 is open for whichever agent takes it first\. Sent to 2 agents/);
  assert.match(told(w, 'sess-a'), /Handoff w1, for whichever agent on shop takes it first: "rerun the flaky suite"/);
  assert.equal(dibs(w, 'api', ['handoff', 'take', 'w1'], as('sess-b')).code, 0);
  const second = dibs(w, 'web-app', ['handoff', 'take', 'w1'], as('sess-a'));
  assert.equal(second.code, 1);
  assert.match(second.err, /w1 is already taken by api/);

  b.kill();
  await b.done;
  assert.deepEqual(board(w.home, w.opts()).handoffs.map(x => [x.id, x.state, x.taker]), [['w1', 'open', null]]);
  dibs(w, 'viewer', ['handoff', 'list']);
  assert.match(dibs(w, 'lead', ['why'], as()).err, /Your handoff w1 \("rerun the flaky suite"\) is open again: api took it, and its session ended before it was done/);

  assert.equal(dibs(w, 'web-app', ['handoff', 'take', 'w1'], as('sess-a')).code, 0);
  const back = dibs(w, 'web-app', ['handoff', 'back', 'w1', 'no time today'], as('sess-a'));
  assert.equal(back.code, 0, back.err);
  assert.match(dibs(w, 'lead', ['why'], as()).err, /web-app gave back your handoff w1 \("rerun the flaky suite"\): no time today\. It's open to any agent now/);
  assert.equal(board(w.home, w.opts()).handoffs[0].state, 'open');
  assert.equal(dibs(w, 'lead', ['handoff', 'cancel', 'w1'], as()).code, 0);
  assert.deepEqual(board(w.home, w.opts()).handoffs, []);
});
