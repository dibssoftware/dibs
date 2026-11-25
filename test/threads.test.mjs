// The page's grouping of agents (web/threads.js): each session's main agent with its
// subagents under it, the same rule the Mac and iPhone apps use (AgentTree.swift).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'web', 'threads.js'), 'utf8'), { filename: 'threads.js' });
const { groupThreads, ownName, describe } = globalThis.dibsThreads;
const th = (to, agent, session, last, extra = {}) => ({ to, agent, session, last, agentId: to === agent ? 'main' : 'x', ...extra });

test('subagents go under the main agent of their session, even when two sessions share a name', () => {
  const groups = groupThreads([
    th('web-app', 'web-app', 's1', 10),
    th('web-app', 'web-app', 's2', 30),
    th('web-app/tests#aa11', 'web-app', 's1', 50),
    th('web-app/review#bb22', 'web-app', 's1', 20),
    th('api', 'api', 's3', 40),
  ]);
  assert.deepEqual(groups.map(g => [g.id, g.main?.to, g.subs.map(s => s.to)]), [
    ['s:s1', 'web-app', ['web-app/tests#aa11', 'web-app/review#bb22']],
    ['s:s3', 'api', []],
    ['s:s2', 'web-app', []],
  ]);
  assert.equal(groups[0].last, 50, 'a group is as recent as its latest subagent');
});

test('a subagent whose session has no main thread still gets a group, headed by its main agent\'s name; the desk comes first', () => {
  const groups = groupThreads([
    th('desk', 'desk', 'd', 1),
    th('ios/general-purpose#cc33', 'ios', 's9', 99),
    th('ios/general-purpose#dd44', 'ios', 's9', 98),
  ], 'desk');
  assert.deepEqual(groups.map(g => [g.name, g.main?.to ?? null, g.subs.length]), [['desk', 'desk', 0], ['ios', null, 2]]);
});

test('from a dibs that sends no session, a subagent goes under the main agent of the same name', () => {
  const groups = groupThreads([th('web-app', 'web-app', null, 5), th('web-app/tests', 'web-app', null, 6)]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].subs[0].to, 'web-app/tests');
});

test('a subagent\'s own name drops its session\'s, and keeps the tag that tells two apart', () => {
  assert.deepEqual(ownName(th('web-app/general-purpose#a5d81d', 'web-app', 's', 1)), { name: 'general-purpose', tag: 'a5d81d' });
  assert.deepEqual(ownName(th('web-app/tests', 'web-app', 's', 1)), { name: 'tests', tag: null });
  assert.deepEqual(ownName(th('web-app', 'web-app', 's', 1)), { name: 'web-app', tag: null });
});

test('what a row says about an agent: its title, facts and live step; a subagent falls back to its brief and says what its kind can do', () => {
  const now = 1_000_000_000;
  const main = describe(th('web', 'web', 's', 1, { alive: true, reach: 'working',
    about: { title: 'Safari login fix', project: 'shop', branch: 'login', model: 'Opus 5.5', started: now - 3600e3, now: { text: 'Run the login tests', at: now - 60e3 } } }), now);
  assert.equal(main.title, 'Safari login fix');
  assert.deepEqual(main.facts, ['shop on login', 'Opus 5.5']);
  assert.deepEqual(describe(th('w', 'w', 's', 1, { about: { project: 'shop', branch: 'main' } }), now).facts, ['shop'], 'the main branch goes without saying');
  assert.equal(main.doing.text, 'Run the login tests');
  const sub = describe(th('web/Explore#ab12', 'web', 's', 1, { alive: true, reach: 'working', about: { kind: 'Explore', brief: 'Find the login form', lead: 'Safari login fix' } }), now);
  assert.equal(sub.title, 'Find the login form');
  assert.equal(sub.brief, '', 'the brief is not said twice');
  assert.equal(sub.kindWords, 'Explorer: searches the code, changes nothing');
  assert.equal(sub.lead, 'Safari login fix');
});

test('what an agent\'s screens leave out: missing fields, a stale or ended agent\'s step, and a task past its due time reads overdue', () => {
  const now = 1_000_000_000;
  const bare = describe(th('api', 'api', 's', 1), now);
  assert.deepEqual([bare.title, bare.facts, bare.doing, bare.task, bare.kind, bare.asked], ['', [], null, null, '', '']);
  const stale = describe(th('api', 'api', 's', 1, { alive: true, reach: 'working', about: { now: { text: 'Editing a.js', at: now - 3600e3 } } }), now);
  assert.equal(stale.doing, null, 'an hour-old step is not what it is doing now');
  const ended = describe(th('api', 'api', 's', 1, { alive: false, reach: 'ended', about: { now: { text: 'Editing a.js', at: now } } }), now);
  assert.equal(ended.doing, null);
  const custom = describe(th('api/nuts-sheet', 'api', 's', 1, { about: { kind: 'nuts-sheet' } }), now);
  assert.equal(custom.kindWords, 'Nuts sheet agent', 'a kind dibs has no words for is said by its name');
  const task = state => describe(th('api', 'api', 's', 1, { task: { name: 'login', text: 'tests pass', state, eta: now - 60e3 } }), now).taskDue;
  assert.equal(task('doing'), 'overdue', 'past its eta');
  assert.equal(task('overdue'), 'overdue');
  assert.equal(task('done'), 'done');
});
