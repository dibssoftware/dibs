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
const { groupThreads, ownName } = globalThis.dibsThreads;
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
