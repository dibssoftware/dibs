// Work items (dibs work): claimed by one agent at a time, blocked until what they wait on is
// done, closed with proof dibs checked itself, and the same list dibs handoff reads and writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, gitProject, flat, board, HOME } from './helpers.mjs';

const as = (agent, o = {}) => ({ agent, ...o, env: { AI_AGENT: '1', ...o.env } });
const person = { env: { DIBS_OWNER: '1' } };
const items = (home, o = {}) => JSON.parse(sync(home, ['work', 'list', '--all', '--json'], o).out).items;
const item = (home, id) => items(home).find(i => i.id === id);
const ok = r => { assert.equal(r.code, 0, r.err || r.out); return r; };
const commit = (dir, msg) => {
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', msg], { cwd: dir });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
};

test('two agents asking for the next item never get the same one, and a claimed item refuses a second claimer (exit 1)', t => {
  const home = tmp(t, 'work');
  ok(sync(home, ['work', 'add', 'fix the login test', '--goal', 'passes 20 runs in a row'], person));
  ok(sync(home, ['work', 'add', 'update the API docs'], person));
  const a = ok(sync(home, ['work', 'next'], as('api')));
  assert.match(a.out, /^w1 is yours: "fix the login test"\nDone when: passes 20 runs in a row/);
  const b = ok(sync(home, ['work', 'next'], as('web')));
  assert.match(b.out, /^w2 is yours: "update the API docs"/);
  const none = sync(home, ['work', 'next'], as('ios'));
  assert.equal(none.code, 1);
  assert.match(none.err, /nothing to claim/);
  const taken = sync(home, ['work', 'claim', 'w1'], as('ios'));
  assert.equal(taken.code, 1);
  assert.match(taken.err, /w1 is already claimed by api/);
  assert.deepEqual(items(home).map(i => [i.id, i.state, i.owner, i.from]), [['w1', 'claimed', 'api', 'the person'], ['w2', 'claimed', 'web', 'the person']]);
  // Given back, it's anyone's again.
  ok(sync(home, ['work', 'back', 'w1', 'no time'], as('api')));
  assert.match(ok(sync(home, ['work', 'next'], as('ios'))).out, /^w1 is yours/);
});

test('an item waiting on another is blocked, says why, and can be claimed once that one is done', t => {
  const home = tmp(t, 'work');
  ok(sync(home, ['work', 'add', 'build the endpoint'], as('lead')));
  ok(sync(home, ['work', 'add', 'write the client', '--after', 'w1'], as('lead')));
  ok(sync(home, ['work', 'claim', 'w1'], as('api')));
  const early = sync(home, ['work', 'claim', 'w2'], as('web'));
  assert.equal(early.code, 1);
  assert.match(early.err, /w2 can't be claimed yet: it waits on w1 \("build the endpoint", api has it\)/);
  assert.equal(sync(home, ['work', 'next'], as('web')).code, 1, 'next skips it too');
  const w2 = item(home, 'w2');
  assert.equal(w2.state, 'blocked');
  assert.deepEqual(w2.after, [{ id: 'w1', title: 'build the endpoint', state: 'claimed' }]);
  assert.match(flat(ok(sync(home, ['work'], as('viewer'))).out), /w2 +"write the client" +blocked: waits on w1/);
  const done = ok(sync(home, ['work', 'done', 'w1', 'endpoint is live'], as('api')));
  assert.match(done.out, /Now free to claim: w2\./);
  assert.match(ok(sync(home, ['work', 'next'], as('web'))).out, /^w2 is yours: "write the client"/);
  // An item can't wait on one that waits on it.
  ok(sync(home, ['work', 'add', 'third'], as('lead')));
  ok(sync(home, ['work', 'block', 'w3', '--after', 'w2'], as('lead')));
  assert.equal(sync(home, ['work', 'block', 'w2', '--after', 'w3'], as('lead')).code, 1);
});

test('done carries proof dibs checked: the agent\'s last passing run and a commit made since it claimed the item', t => {
  const home = tmp(t, 'work');
  const repo = gitProject(t);
  commit(repo, 'before the claim');
  ok(sync(home, ['work', 'add', 'make login pass'], person));
  ok(sync(home, ['work', 'claim', 'w1'], as('api', { cwd: repo })));
  ok(sync(home, ['run', 'test', '-m', 'run the login suite', '--', 'true'], as('api', { cwd: repo })));
  // Another agent's passing run proves nothing about api's work.
  ok(sync(home, ['run', 'heavy', '-m', 'not mine in this test', '--', 'true'], as('web', { cwd: repo })));
  const sha = commit(repo, 'fix login');
  const bad = sync(home, ['work', 'done', 'w1', '--commit', 'deadbeef'], as('api', { cwd: repo }));
  assert.equal(bad.code, 1, 'a commit git does not have is refused');
  assert.match(bad.err, /git has no commit deadbeef/);
  assert.equal(item(home, 'w1').state, 'claimed', 'and nothing was closed');
  const r = ok(sync(home, ['work', 'done', 'w1', 'login passes', '--build', '412'], as('api', { cwd: repo })));
  assert.match(r.out, new RegExp(`^w1 is done, proved by: suite passed [^,]+, commit ${sha.slice(0, 7)}; build 412, on the agent's word\\.`));
  const p = item(home, 'w1').proof;
  assert.equal(p.proved, true);
  assert.deepEqual(p.items.map(i => [i.kind, i.checked]), [['run', true], ['commit', true], ['build', false]]);
  assert.equal(p.items[0].what, 'run the login suite');
  assert.equal(p.items[1].sha, sha);
  assert.match(ok(sync(home, ['work', 'show', 'w1'], as('viewer'))).out, /Done, proved by: suite passed/);
  const recap = JSON.parse(ok(sync(home, ['recap', '--json', '--since', '1h'], as('viewer'))).out);
  assert.deepEqual(recap.done.map(d => [d.id, d.who, d.proof.proved]), [['w1', 'api', true]]);
});

test('done with nothing dibs can check reads "no proof", and a run that failed after it passed is no proof either', t => {
  const home = tmp(t, 'work');
  const dir = tmp(t, 'plain');
  ok(sync(home, ['work', 'add', 'tidy the readme'], person));
  ok(sync(home, ['work', 'claim', 'w1'], as('api', { cwd: dir })));
  ok(sync(home, ['run', 'test', '-m', 'suite in this test', '--', 'true'], as('api', { cwd: dir })));
  // Run another way (a narrower filter, say), it failed: the suite isn't passing now.
  assert.equal(sync(home, ['run', 'test', '-m', 'suite in this test', '--', 'false'], as('api', { cwd: dir })).code, 1);
  const r = ok(sync(home, ['work', 'done', 'w1', '--url', 'https://example.com/pr/3'], as('api', { cwd: dir })));
  assert.match(r.out, /^w1 is done, no proof dibs could check \(https:\/\/example\.com\/pr\/3, on the agent's word\)\./);
  assert.equal(item(home, 'w1').proof.proved, false);
  assert.match(flat(ok(sync(home, ['work'], as('viewer'))).out), /"tidy the readme" +done by api [^,]+, no proof dibs could check/);
});

test('progress posts under an item\'s id are its log: --blocked blocks it, a plain post clears that, --done closes it', t => {
  const home = tmp(t, 'work');
  ok(sync(home, ['work', 'add', 'migrate the database'], as('lead')));
  ok(sync(home, ['work', 'claim', 'w1'], as('api')));
  ok(sync(home, ['progress', 'wrote the migration', '--task', 'w1'], as('api')));
  const b = ok(sync(home, ['progress', 'staging db is down', '--task', 'w1', '--blocked'], as('api')));
  assert.match(b.out, /w1 is marked blocked/);
  assert.deepEqual([item(home, 'w1').state, item(home, 'w1').blocked], ['blocked', 'staging db is down']);
  ok(sync(home, ['progress', 'staging is back', '--task', 'w1'], as('api')));
  assert.equal(item(home, 'w1').state, 'claimed');
  const d = ok(sync(home, ['progress', 'migrated', '--task', 'w1', '--done'], as('api')));
  assert.match(d.out, /^Posted to w1, marked done\.\nw1 is done, no proof\.$/m);
  const w1 = item(home, 'w1');
  assert.equal(w1.state, 'done');
  assert.deepEqual(w1.log.map(p => [p.text, p.state]), [['wrote the migration', 'doing'], ['staging db is down', 'blocked'], ['staging is back', 'doing'], ['migrated', 'done']]);
  // A progress task with its own name is an item too, owned by whoever posts it.
  ok(sync(home, ['progress', 'reading the crash logs', '--task', 'crashes'], as('ios')));
  const task = items(home).find(i => i.source === 'progress');
  assert.deepEqual([task.id, task.title, task.state, task.owner], ['ios/crashes', 'crashes', 'claimed', 'ios']);
});

test('handoffs and work items are one list with w ids (h2 still names w2), and the file keeps the words an older dibs reads', t => {
  const home = tmp(t, 'work');
  ok(sync(home, ['handoff', 'rerun the flaky suite'], as('lead')));
  ok(sync(home, ['work', 'add', 'ship the docs', '--files', 'docs/**'], as('lead')));
  assert.deepEqual(JSON.parse(ok(sync(home, ['handoff', 'list', '--json'], as('viewer'))).out).handoffs.map(x => [x.id, x.state]), [['w1', 'open'], ['w2', 'open']]);
  ok(sync(home, ['handoff', 'take', 'h2'], as('web')));
  assert.equal(item(home, 'w2').owner, 'web');
  ok(sync(home, ['work', 'claim', 'w1'], as('api')));
  ok(sync(home, ['handoff', 'done', 'h1', 'reran it'], as('api')));
  const stored = JSON.parse(fs.readFileSync(path.join(home, 'handoffs.json'), 'utf8')).handoffs;
  assert.deepEqual(stored.map(x => x.state), ['done', 'taken'], 'stored states stay the ones an older dibs knows');
  assert.ok(stored[0].proof, 'a handoff closed with dibs handoff done has its proof too');
  assert.equal(item(home, 'w1').proof.line, 'no proof');
  // A file an older dibs wrote, with none of the new fields, reads as items.
  fs.writeFileSync(path.join(home, 'handoffs.json'), JSON.stringify({ seq: 1, handoffs: [{ id: 1, title: 'old one', from: null, to: null, state: 'open', at: Date.now() }] }));
  assert.deepEqual(items(home).map(i => [i.id, i.state, i.from, i.takeable]), [['w1', 'open', 'the person', true]]);
});

test('dibs work next skips an item whose files another agent\'s claimed item touches', t => {
  const home = tmp(t, 'work');
  const repo = gitProject(t);
  ok(sync(home, ['work', 'add', 'auth tokens', '--files', 'src/auth/**'], as('lead', { cwd: repo })));
  ok(sync(home, ['work', 'add', 'login form', '--files', 'src/auth/login.ts'], as('lead', { cwd: repo })));
  ok(sync(home, ['work', 'add', 'billing'], as('lead', { cwd: repo })));
  ok(sync(home, ['work', 'claim', 'w1'], as('api', { cwd: repo })));
  assert.match(ok(sync(home, ['work', 'next'], as('web', { cwd: repo }))).out, /^w3 is yours: "billing"/);
  assert.equal(sync(home, ['work', 'next'], as('ios', { cwd: repo })).code, 1, 'w2 waits for the files');
  ok(sync(home, ['work', 'done', 'w1'], as('api', { cwd: repo })));
  assert.match(ok(sync(home, ['work', 'next'], as('ios', { cwd: repo }))).out, /^w2 is yours: "login form"\nFiles: src\/auth\/login\.ts/);
});

test('the page, paired phones and the board read work items, with each done one\'s proof', async t => {
  const web = await import('../src/web.mjs');
  ok(sync(HOME, ['work', 'add', 'board item'], person));
  const r = await web.api({ method: 'GET', path: '/api/work' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.items.some(i => i.id === 'w1' && i.state === 'open' && i.takeable && i.from === 'the person'));
  assert.equal(web.remoteAccess('GET', '/api/work', false), null, 'a look-only phone may read it');
  t.after(() => fs.rmSync(path.join(HOME, 'handoffs.json'), { force: true }));
  const home = tmp(t, 'work');
  ok(sync(home, ['work', 'add', 'on the board'], person));
  ok(sync(home, ['work', 'claim', 'w1'], as('api')));
  ok(sync(home, ['work', 'done', 'w1'], as('api')));
  assert.deepEqual(board(home).work.map(i => [i.id, i.state, i.proof.line]), [['w1', 'done', 'no proof']]);
  assert.match(ok(sync(home, [], as('viewer'))).out, /Work +w1 "on the board" +done by api [^,]+, no proof/);
});

test('the apps drop a work item as the person: it reads dropped, whoever claimed it is told, and a look-only phone may not', async t => {
  const web = await import('../src/web.mjs');
  t.after(() => fs.rmSync(path.join(HOME, 'handoffs.json'), { force: true }));
  ok(sync(HOME, ['work', 'add', 'drop me'], person));
  const id = items(HOME).find(i => i.title === 'drop me').id;
  ok(sync(HOME, ['work', 'claim', id], as('api')));
  const r = await web.api({ method: 'POST', path: `/api/work/${id}/drop`, body: { reason: 'not needed after the redesign' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const x = items(HOME).find(i => i.id === id);
  assert.equal(x.state, 'dropped');
  assert.match(sync(HOME, ['threads', '--json']).out, /dropped by the person: stop working on it/i);
  assert.equal((await web.api({ method: 'POST', path: `/api/work/${id}/drop`, body: {} })).status, 404, 'dropped already');
  assert.equal((await web.api({ method: 'POST', path: '/api/work/nope/drop', body: {} })).status, 400);
  assert.equal(web.remoteAccess('POST', `/api/work/${id}/drop`, false), 'look');
  assert.equal(web.remoteAccess('POST', `/api/work/${id}/drop`, true), null);
});
