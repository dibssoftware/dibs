// dibs recap (src/recap.mjs): what happened while the person was away, the same on the terminal,
// the page and the phone; and the phone hearing when an agent finishes a task or is stuck (src/push.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, env, BIN, HOME } from './helpers.mjs';
import { spawnSync } from 'node:child_process';
import { recapOf, sinceOf, lines } from '../src/recap.mjs';
import { gather, describe } from '../src/push.mjs';
import * as web from '../src/web.mjs';

const MIN = 6e4, H = 36e5, T = Date.UTC(2026, 10, 26, 18);
const since = T - 2 * H;
const post = (who, task, at, state = 'doing', text = `on ${task}`) => ({ at, who, project: 'app', task, state, text });
const end = (key, at, code, more = {}) => ({ at, kind: 'end', type: 'run', id: at, key, who: 'a1', res: ['test'], code, purpose: key, ...more });

test('a recap lists tasks finished and stuck since the last look, leaving out older ones and ones reopened', () => {
  const r = recapOf({ since, t: T, events: [], questions: [], threads: [], posts: [
    post('a1', 'login', T - 3 * H), post('a1', 'login', T - H, 'done', 'login ships'),
    post('a2', 'old', T - 5 * H, 'done'),
    post('a3', 'deploy', T - 30 * MIN, 'blocked', 'needs the staging key'),
    post('a4', 'redo', T - 90 * MIN, 'done'), post('a4', 'redo', T - 20 * MIN, 'doing', 'found another bug'),
  ] });
  assert.deepEqual(r.done.map(x => [x.who, x.task, x.text]), [['a1', 'login', 'login ships']]);
  assert.deepEqual(r.stuck.map(x => [x.who, x.task, x.text]), [['a3', 'deploy', 'needs the staging key']]);
  assert.equal(r.empty, false);
});

test('a recap names only failures that stayed failed and were due; a fixed failure or a stopped run is not news', () => {
  const r = recapOf({ since, t: T, posts: [], questions: [], threads: [], events: [
    end('flaky', T - H, 1), end('flaky', T - 50 * MIN, 0),
    end('build', T - 40 * MIN, 65),
    end('ship', T - 30 * MIN, 1, { due: T - 35 * MIN }),
    end('killed', T - 20 * MIN, 143),
    end('before', T - 3 * H, 1, { due: T - 3 * H }),
  ] });
  assert.deepEqual(r.failed.map(x => x.what), ['ship']);
  assert.equal(r.failing, 2, 'build and ship are still failing; flaky passed and killed was stopped');
  assert.equal(r.ran, 1);
});

test('a recap counts what agents decided without asking and the notes they left the person', () => {
  const r = recapOf({ since, t: T, posts: [], events: [],
    questions: [
      { id: 7, state: 'decided', agent: 'a1', text: 'Retry the flaky test?', answer: 'yes', asked: T - H, answeredAt: T - H },
      { id: 6, state: 'answered', agent: 'a1', text: 'Ship?', answer: 'no', asked: T - H, answeredAt: T - 50 * MIN },
      { id: 5, state: 'decided', agent: 'a2', text: 'Old one', answer: 'no', asked: T - 4 * H, answeredAt: T - 4 * H },
    ],
    threads: [{ to: 'a1', last: T - MIN, messages: [
      { from: 'agent', kind: 'note', at: T - 10 * MIN }, { from: 'agent', kind: 'note', at: T - 5 * MIN },
      { from: 'person', kind: 'message', at: T - 4 * MIN }, { from: 'agent', kind: 'note', at: T - 3 * H },
    ] }] });
  assert.deepEqual(r.decided.map(x => [x.id, x.answer]), [[7, 'yes']]);
  assert.deepEqual(r.notes.map(x => [x.who, x.n]), [['a1', 2]]);
});

test('a recap starts at the last look, unless there is none or it is days old', () => {
  assert.equal(sinceOf(T - H, T), T - H);
  assert.equal(sinceOf(null, T), T - 12 * H);
  assert.equal(sinceOf(T - 5 * 864e5, T), T - 12 * H);
  assert.equal(sinceOf(T + H, T), T - 12 * H, 'a look in the future is a clock gone wrong');
});

test('dibs recap: the person sees what an agent finished, and their next recap starts after it; an agent\'s look moves nothing', t => {
  const home = tmp(t, 'recap');
  const agent = { agent: 'web-app', env: { AI_AGENT: '1' } };
  assert.equal(sync(home, ['progress', 'login page ships', '--task', 'login', '--done'], agent).code, 0);
  const asAgent = sync(home, ['recap'], agent);
  assert.equal(asAgent.code, 0, asAgent.err);
  assert.match(asAgent.out, /Done \(1\)\n\s+web-app, login: login page ships/);
  assert.equal(fs.existsSync(path.join(home, 'recap.json')), false, 'an agent reading the recap is not the person catching up');
  const first = sync(home, ['recap']);
  assert.match(first.out, /web-app, login: login page ships/);
  const again = sync(home, ['recap']);
  assert.match(again.out, /Nothing happened/);
  const json = JSON.parse(sync(home, ['recap', '--json', '--since', '1h']).out);
  assert.deepEqual(json.done.map(x => x.task), ['login'], '--since looks back however far it says');
  assert.equal(sync(home, ['recap', '--since', 'soon']).code, 2);
});

test('the page and paired phones read the recap from the Mac, from the time they ask', async () => {
  const r = await web.api({ method: 'GET', path: `/api/recap?since=${Date.now() - H}` });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  for (const k of ['done', 'stuck', 'failed', 'decided', 'notes']) assert.ok(Array.isArray(r.json[k]), k);
  assert.equal(web.remoteAccess('GET', '/api/recap', false), null, 'a look-only phone may read it');
});

test('the phone hears when an agent finishes a task or says it is stuck, once per post, and not about old ones', () => {
  const file = path.join(HOME, 'progress.jsonl');
  const t = Date.now();
  fs.writeFileSync(file, [
    post('a1', 'login', t - 5 * MIN, 'done', 'login ships'),
    post('a2', 'deploy', t - 2 * MIN, 'blocked', 'needs the staging key'),
    post('a3', 'old', t - 3 * H, 'done'),
    post('a4', 'busy', t - MIN),
  ].map(p => JSON.stringify(p)).join('\n') + '\n');
  try {
    const got = gather(undefined, t).filter(x => x.kind === 'done' || x.kind === 'stuck');
    assert.deepEqual(got.map(x => [x.kind, x.who, x.text]).sort(), [['done', 'a1', 'login: login ships'], ['stuck', 'a2', 'deploy: needs the staging key']]);
    assert.equal(new Set(got.map(x => x.key)).size, 2);
    assert.equal(describe(got.filter(x => x.kind === 'done')).title, 'a1 finished');
    assert.equal(describe(got).title, '1 stuck, 1 finished');
  } finally { fs.rmSync(file, { force: true }); }
});

// 2026-11-17: an agent's worktree was removed while its shell sat in it, and dibs crashed (exit 70).
test('dibs run from a folder that was deleted says so and runs nothing, instead of crashing', { skip: process.platform === 'win32' && 'Windows will not delete a folder a process is in' }, t => {
  const home = tmp(t, 'gone');
  const dir = fs.mkdtempSync(path.join(home, 'cwd-'));
  const marker = path.join(home, 'ran');
  // The shell steps into the folder, deletes it, then calls dibs from there.
  const r = spawnSync('/bin/sh', ['-c', `cd "${dir}" && rmdir "${dir}" && "${process.execPath}" "${BIN}" run test -- touch "${marker}"`], { env: env(home), encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /the folder you're in no longer exists/);
  assert.equal(fs.existsSync(marker), false);
});

test('a recap names agents that stopped mid-task since the last look, and what came of their work', () => {
  const carried = (id, who, title, at, more = {}) => ({ id, title, state: 'open', taker: null, to: null, carry: { who, at, offered: null }, ...more });
  const r = recapOf({ since, t: T, posts: [], events: [], questions: [], threads: [], handoffs: [
    carried('h1', 'web-app', 'login page', T - H),
    carried('h2', 'api', 'rate limits', T - 30 * MIN, { state: 'taken', taker: 'helper' }),
    carried('h3', 'old', 'before the look', T - 3 * H),
    { id: 'h4', title: 'not carried', state: 'open', at: T - MIN },
  ] });
  assert.deepEqual(r.stopped.map(x => [x.who, x.task, x.state, x.taker]), [['api', 'rate limits', 'taken', 'helper'], ['web-app', 'login page', 'open', null]]);
  assert.equal(r.empty, false);
  const said = lines(r, T).join('\n');
  assert.match(said, /Stopped mid-task \(2\)/);
  assert.match(said, /api, rate limits: helper took it/);
  assert.match(said, /web-app, login page: nobody has it: dibs handoff give h1 <agent>/);
});
