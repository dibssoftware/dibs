// dibs progress tasks that went stale: past their ETA (overdue), quiet for hours
// (expired, no longer in progress), and their agents told while they're still open.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { spawnSync } from 'node:child_process';
import { tmp, env, until, track, sync, BIN, HOOK } from './helpers.mjs';
import { tasks, EXPIRE_AFTER, QUIET_AFTER } from '../src/progress.mjs';
import { progressNoticesIn, unsaidNoticesIn } from '../src/notices.mjs';

const MIN = 6e4, H = 36e5, T = Date.UTC(2026, 10, 2, 18);
const post = (task, at, more = {}) => ({ at, who: 'a1', session: 'sess-a', project: 'app', task, state: 'doing', text: `on ${task}`, ...more });

// 2026-11-02: one task kept saying "due midnight" after its PR shipped; another read
// "in progress" with no post for hours.
test('a task past its ETA is overdue; one quiet for hours past its last post and its ETA is expired, not in progress', () => {
  const ks = tasks([
    post('late', T - 2 * H, { eta: T - H }),
    post('shipped', T - 6 * H, { eta: T - EXPIRE_AFTER - MIN }),
    post('quiet', T - EXPIRE_AFTER - MIN),
    post('fresh', T - 2 * H),
    post('closed', T - 9 * H, { state: 'done' }),
  ], T);
  const by = Object.fromEntries(ks.map(k => [k.task, k]));
  assert.deepEqual([by.late.state, by.late.overdue], ['doing', true]);
  assert.equal(by.shipped.state, 'expired');
  assert.equal(by.shipped.expiredAt, by.shipped.eta + EXPIRE_AFTER);
  assert.equal(by.quiet.state, 'expired');
  assert.deepEqual([by.fresh.state, by.fresh.overdue], ['doing', undefined]);
  assert.equal(by.closed.state, 'done');
});

test('an open task past its ETA or quiet for a while gets its agent one notice saying what to post; expired and closed ones none', () => {
  const ns = progressNoticesIn([
    post('late', T - QUIET_AFTER - 2 * MIN, { eta: T - 5 * MIN }),
    post('quiet', T - QUIET_AFTER - 5 * MIN),
    post('busy', T - 5 * MIN),
    post('gone', T - EXPIRE_AFTER - H),
    post('closed', T - 2 * H, { state: 'done' }),
    post('nosession', T - 2 * H, { session: undefined }),
  ], T);
  assert.deepEqual(ns.map(([to, once]) => [to.sessionId, once.split(':')[0], once.split(':')[3]]), [['sess-a', 'late', 'late'], ['sess-a', 'quiet', 'quiet']]);
  const [[, , late], [, , quiet]] = ns;
  assert.match(late, /your progress task "late" was due at .* and is still open\. If it's finished, say so: dibs progress 'where it stands' --task late --done/);
  assert.match(quiet, /your progress task "quiet" has had no post for 50 min\. Post where it stands \(dibs progress 'where it stands' --task quiet\), or close it/);
});

// An agent's report (2026-11-28): "'Post progress' every 45 minutes."
test('a task is nudged once, ever; never while its last post is fresh, even past its ETA; never while a dibs job of its runs; never while its agent has stopped working', () => {
  const quiet = [post('quiet', T - QUIET_AFTER - 5 * MIN)];
  assert.equal(progressNoticesIn(quiet, T, { nagged: { [`${quiet[0].who}:main:quiet`]: T - 5 * H } }).length, 0, 'nudged five hours ago: not again');
  assert.equal(progressNoticesIn([post('late', T - 10 * MIN, { eta: T - 5 * MIN })], T).length, 0, 'posted 10 minutes ago: past its ETA, but fresh');
  assert.equal(progressNoticesIn(quiet, T, { running: () => true }).length, 0, 'its dibs job is running: that is progress the person sees');
  assert.equal(progressNoticesIn(quiet, T, { working: () => false }).length, 0, 'no job running and none for 30 minutes: it waits for its agent quietly');
  assert.ok(progressNoticesIn(quiet, T).every(n => n[4] === true), 'quiet: it never wakes a dibs listen');
});

test('the nudge to post what you are doing comes once per session, and never while a job of its runs or its last post is fresh', () => {
  const work = { prompt: T - 25 * MIN, tool: { at: T - MIN } };
  const sessions = [{ sessionId: 'sess-q', name: 'q' }];
  assert.equal(unsaidNoticesIn(sessions, () => work, [], T).length, 1);
  assert.equal(unsaidNoticesIn(sessions, () => work, [], T, { 'unsaid:sess-q': T - 5 * H }).length, 0, 'told once already, on an earlier prompt');
  assert.equal(unsaidNoticesIn(sessions, () => work, [], T, {}, id => id === 'sess-q').length, 0, 'its dibs job is running');
  assert.equal(unsaidNoticesIn(sessions, () => work, [{ session: 'sess-q', at: T - 30 * MIN }], T).length, 0, 'it posted 30 minutes ago, before the prompt: still fresh');
});

test('the throttle watcher leaves the notice for a quiet task, once, for the session that posted it', async t => {
  const home = tmp(t);
  fs.writeFileSync(path.join(home, 'progress.jsonl'), `${JSON.stringify(post('review', Date.now() - QUIET_AFTER - 5 * MIN))}\n`);
  // Its agent ran a job a few minutes ago: it's at work, so its quiet task is worth a word.
  fs.writeFileSync(path.join(home, 'history.jsonl'), `${JSON.stringify({ key: 'test|npm test', dur: 1000, who: post('review', 0).who, at: Date.now() - 5 * MIN })}\n`);
  const watcher = spawn(process.execPath, [BIN, 'throttle', '--watch'], { env: env(home), stdio: 'ignore' });
  track(t, watcher);
  const notices = () => { try { return JSON.parse(fs.readFileSync(path.join(home, 'messages.json'), 'utf8')).messages.filter(m => m.kind === 'notice'); } catch { return []; } };
  await until(() => notices().length > 0);
  const [n] = notices();
  assert.equal(n.session, 'sess-a');
  assert.match(n.text, /your progress task "review" has had no post for/);
  await until(() => fs.existsSync(path.join(home, 'nags.json')));
  assert.ok(Object.keys(JSON.parse(fs.readFileSync(path.join(home, 'nags.json'), 'utf8'))).length, 'the nudge is remembered, so a watcher restart can\'t repeat it');
});

test("a subagent's post is its own task: the hook names who posted, and its nudge goes to it, not to its lead", t => {
  const home = tmp(t);
  const sub = { session_id: 'sess-a', cwd: '/work/app', hook_event_name: 'PreToolUse', tool_name: 'Bash', permission_mode: 'default',
    tool_input: { command: 'dibs progress "fixing the flake" --task ask-actions-flake --eta 20m' }, agent_id: 'agent-7f3e9c', agent_type: 'flake-fixer' };
  const h = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(sub), env: env(home), encoding: 'utf8' });
  assert.equal(h.status, 0, h.stderr);
  const r = sync(home, ['progress', 'fixing the flake', '--task', 'ask-actions-flake', '--eta', '20m'], { env: { CLAUDE_CODE_SESSION_ID: 'sess-a' } });
  assert.equal(r.code, 0, r.err);
  const [p] = fs.readFileSync(path.join(home, 'progress.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual([p.agentId, p.label, p.session], ['agent-7f3e9c', 'flake-fixer', 'sess-a']);

  // The lead posts a task of the same name: two tasks, each nudged to its own poster.
  const T = p.at + 2 * H;
  const lead = { ...p, agentId: undefined, label: undefined, at: p.at, eta: undefined };
  const ns = progressNoticesIn([p, lead], T);
  assert.deepEqual(ns.map(([to]) => to.agentId || 'main').sort(), ['agent-7f3e9c', 'main']);
});

test("a subagent that ended with its task open: dibs closes it and its lead hears once; nothing is nudged to the gone subagent", () => {
  const p = post('ask-actions-flake', T - QUIET_AFTER - 5 * MIN, { agentId: 'agent-7f3e9c', label: 'flake-fixer' });
  const nagged = {};
  const [[to, , text, task, quiet, close]] = progressNoticesIn([p], T, { nagged, ended: () => true });
  assert.equal(to.agentId, undefined, 'to the session lead');
  assert.match(text, /^your subagent flake-fixer ended with its progress task "ask-actions-flake" still open \(last post at [^)]+\), so dibs closed it\./);
  assert.equal(quiet, true);
  assert.equal(close.task, 'ask-actions-flake', 'the task to close');
  nagged[task] = T;
  assert.deepEqual(progressNoticesIn([p], T + 3 * H, { nagged, ended: () => true }), [], 'once, ever');
});

// The person's review (2026-11-28): "Post progress" came at 11 PM with nothing changed, and a
// subagent's open task was to be let go "5 hr 15 min from now".
test("the watcher closes a subagent's task once it has ended, and never nudges an agent that hasn't worked since its last post", async t => {
  const home = tmp(t);
  const old = Date.now() - QUIET_AFTER - 5 * MIN;
  fs.writeFileSync(path.join(home, 'progress.jsonl'), [post('nightly', old), post('flake', old, { agentId: 'agent-7f3e9c', label: 'flake-fixer' })].map(p => JSON.stringify(p)).join('\n') + '\n');
  // Its last dibs job ended before its last post: nothing new since.
  fs.writeFileSync(path.join(home, 'history.jsonl'), `${JSON.stringify({ key: 'test|npm test', dur: 1000, who: 'a1', at: old - MIN })}\n`);
  const watcher = spawn(process.execPath, [BIN, 'throttle', '--watch'], { env: env(home), stdio: 'ignore' });
  track(t, watcher);
  const lines = () => fs.readFileSync(path.join(home, 'progress.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  await until(() => lines().length === 3);
  assert.deepEqual([lines()[2].task, lines()[2].state, lines()[2].by], ['flake', 'done', 'dibs']);
  const list = sync(home, ['progress', 'list', '--all', '--json']);
  assert.deepEqual(JSON.parse(list.out).map(k => k.task), ['nightly'], 'the subagent\'s task is closed; the lead\'s stays open');
  await until(() => fs.existsSync(path.join(home, 'nags.json')));
  const notices = JSON.parse(fs.readFileSync(path.join(home, 'messages.json'), 'utf8')).messages.filter(m => m.kind === 'notice');
  assert.deepEqual(notices.map(n => n.once.split(':')[0]), ['left'], 'the lead hears its subagent\'s task was closed, and nothing about its own quiet task');
});
