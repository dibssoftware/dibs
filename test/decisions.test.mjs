// Decisions agents can look up (src/decisions.mjs): every question answered, every
// two-way door walked through and every `dibs decide`, kept for good per project.
// dibs question answers from a clear match instead of asking the person again;
// a revoked decision is never cited; a new session hears that some exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, flat, gitProject, PERSON, AGENT, HOOK } from './helpers.mjs';
import * as web from '../src/web.mjs';
import { same } from '../src/decisions.mjs';

const qs = h => JSON.parse(sync(h, ['questions', '--json'], { agent: 'viewer' }).out);
const kept = (h, ...args) => JSON.parse(sync(h, ['decisions', '--json', ...args], { agent: 'viewer' }).out).decisions;
const ONE_WAY = ['Drop the legacy orders table now?', '--options', 'yes,no', '--recommend', 'yes', '-m', 'nothing reads it since March',
  '--one-way', 'the rows are gone for good'];

test('the person answers a one-way door once: another agent asking the same in that project gets the answer, and nobody is asked', t => {
  const h = tmp(t), app = gitProject(t), other = gitProject(t);
  const id = sync(h, ['question', ...ONE_WAY], { agent: 'a1', cwd: app }).out.trim();
  assert.equal(sync(h, ['answer', id, 'no'], PERSON).code, 0);
  const [d] = kept(h);
  assert.deepEqual([d.text, d.answer, d.by, d.byAgent, d.kind], ['Drop the legacy orders table now?', 'no', 'the person', false, 'answered']);

  // Different words around the same question still match; the answer is stdout, as an answer is.
  const r = sync(h, ['question', 'Should we drop the legacy orders table?', '--options', 'yes,no', '--recommend', 'yes', '-m', 'unused',
    '--one-way', 'the rows are gone for good', '--wait'], { agent: 'a2', cwd: app });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), 'no');
  assert.match(flat(r.err), /decided on \d\d-\d\d by the person: no \(decision 1, on "Drop the legacy orders table now\?"\)\. Nobody was asked.* --again/);
  assert.equal(qs(h).open, 0, 'the person was not asked again');

  // In another project it's a new question.
  sync(h, ['question', ...ONE_WAY], { agent: 'a2', cwd: other });
  assert.equal(qs(h).open, 1);
  // --again asks anyway.
  assert.match(sync(h, ['question', ...ONE_WAY, '--again'], { agent: 'a3', cwd: app }).err, /queued for the person/);
  assert.equal(qs(h).open, 2);
});

test('only a clear match is cited: another number, a "not", or different words reach the person', t => {
  const h = tmp(t), app = gitProject(t);
  const ship = n => ['question', `Ship build ${n} to TestFlight now?`, '--options', 'yes,no', '--recommend', 'yes', '-m', 'tests pass',
    '--one-way', 'testers get it at once'];
  sync(h, ['answer', sync(h, ship(123), { agent: 'a1', cwd: app }).out.trim(), 'yes'], PERSON);
  assert.equal(sync(h, ship(123), { agent: 'a2', cwd: app }).out.trim(), 'yes', 'the same build: cited');
  assert.equal(qs(h).open, 0);
  sync(h, ship(124), { agent: 'a2', cwd: app });
  assert.equal(qs(h).open, 1, 'build 124 is not build 123');
  // An answer in the person's own words is kept and listed, never cited.
  const rename = ['question', 'Rename the public API package now?', '--options', 'yes,no', '--recommend', 'yes', '-m', 'clearer', '--one-way', 'users import it by name'];
  sync(h, ['answer', sync(h, rename, { agent: 'a1', cwd: app }).out.trim(), 'not yet, ask me Monday'], PERSON);
  assert.equal(kept(h)[0].answer, 'not yet, ask me Monday');
  sync(h, rename, { agent: 'a2', cwd: app });
  assert.equal(qs(h).open, 2);
  assert.ok(!same('Ship build 123 to TestFlight now?', 'Do not ship build 123 to TestFlight now?'));
  assert.ok(!same('Delete the release branch now?', 'Delete the staging branch now?'));
  assert.ok(same('use Postgres 16 for staging', 'Should staging use Postgres 16?'));
});

test('an agent\'s decision answers a two-way door, never a one-way one, and never what only the person can do', t => {
  const h = tmp(t), app = gitProject(t);
  const d = sync(h, ['decide', 'use Postgres 16 for staging', '-m', 'it matches production', '--tags', 'db'], { agent: 'a1', cwd: app, ...AGENT });
  assert.equal(d.code, 0, d.err);
  assert.match(d.out, /decision 1 kept for .*: use Postgres 16 for staging/);
  const two = sync(h, ['question', 'Should staging use Postgres 16?', '--recommend', 'no', '-m', 'unsure'], { agent: 'a2', cwd: app });
  assert.equal(two.out.trim(), 'use Postgres 16 for staging');
  assert.match(flat(two.err), /by a1: use Postgres 16 for staging, because it matches production/);
  assert.equal(qs(h).questions.length, 0, 'nothing was asked or decided anew');

  sync(h, ['question', 'Should staging use Postgres 16?', '--recommend', 'yes', '-m', 'x', '--one-way', 'migrating back takes a day'], { agent: 'a2', cwd: app });
  assert.equal(qs(h).open, 1, 'a one-way door goes to the person unless the person decided it');
  sync(h, ['decide', 'sign in to the staging database console', '-m', 'done once'], { ...PERSON, cwd: app });
  sync(h, ['question', 'Sign in to the staging database console?', '--options', 'done,cant', '--recommend', 'done', '-m', 'x',
    '--needs-you', 'only you have the staging password'], { agent: 'a2', cwd: app });
  assert.equal(qs(h).open, 2, 'a login is needed every time');
});

test('the asker collects its own answer as before, and a two-way door it walked through stays its answer', t => {
  const h = tmp(t), app = gitProject(t);
  const id = sync(h, ['question', ...ONE_WAY], { agent: 'a1', cwd: app }).out.trim();
  sync(h, ['answer', id, 'yes'], PERSON);
  const r = sync(h, ['question', ...ONE_WAY, '--wait'], { agent: 'a1', cwd: app });
  assert.equal(r.out.trim(), 'yes');
  assert.doesNotMatch(r.err, /decided on/, 'its own question, collected, not cited');
  assert.equal(qs(h).questions.find(q => q.id === Number(id)).state, 'answered');
});

test('a revoked decision is never cited again; dibs decisions hides it unless --all, and finds the rest by their words', t => {
  const h = tmp(t), app = gitProject(t), other = gitProject(t);
  sync(h, ['answer', sync(h, ['question', ...ONE_WAY], { agent: 'a1', cwd: app }).out.trim(), 'no'], PERSON);
  sync(h, ['decide', 'deploy the web app on Fridays only before noon', '-m', 'nobody is around after', '--tags', 'deploy'], { ...PERSON, cwd: app });
  sync(h, ['decide', 'use Postgres 16 for staging', '-m', 'matches production'], { ...PERSON, cwd: other });

  assert.deepEqual(kept(h, '--about', 'friday deploys').map(d => d.id), [2], 'closest first, by the words they share');
  assert.deepEqual(kept(h, 'legacy', 'table').map(d => d.id), [1]);
  assert.deepEqual(sync(h, ['decisions', '--project', '--json'], { cwd: app }).out && JSON.parse(sync(h, ['decisions', '--project', '--json'], { cwd: app }).out).decisions.map(d => d.id), [2, 1]);
  assert.match(sync(h, ['decisions'], { agent: 'viewer' }).out, /3 decisions, newest first[\s\S]*#1 .*the person\n\s+Drop the legacy orders table now\? -> no/);

  const rv = sync(h, ['decisions', 'revoke', '1', '-m', 'we need the rows for the audit'], PERSON);
  assert.equal(rv.code, 0, rv.err);
  assert.match(rv.out, /revoked decision 1/);
  assert.equal(sync(h, ['decisions', 'revoke', '1'], PERSON).code, 1, 'already revoked');
  assert.equal(sync(h, ['decisions', 'revoke', '99'], PERSON).code, 1);
  assert.deepEqual(kept(h).map(d => d.id), [3, 2]);
  assert.equal(kept(h, '--all').find(d => d.id === 1).revoked.why, 'we need the rows for the audit');
  assert.match(sync(h, ['question', ...ONE_WAY], { agent: 'a2', cwd: app }).err, /queued for the person/, 'asked again, not cited');
  const hist = JSON.parse(sync(h, ['history', '--json'], { agent: 'viewer' }).out).changes || [];
  assert.ok(JSON.stringify(hist).includes('revoke decision') || fs.readFileSync(path.join(h, 'events.jsonl'), 'utf8').includes('revoke decision'), 'on the record');
});

test('a question with options is answered only from past questions, never from a dibs decide sentence that is none of them', t => {
  const h = tmp(t), app = gitProject(t);
  sync(h, ['decide', 'use Postgres 16 for staging', '-m', 'it matches production'], { ...PERSON, cwd: app });
  const ask = ['question', 'Should staging use Postgres 16?', '--options', 'yes,no', '--recommend', 'yes', '-m', 'it matches production'];
  const first = sync(h, ask, { agent: 'a1', cwd: app });
  assert.equal(first.out.trim(), 'yes', 'its own two-way call, not the decide sentence');
  assert.doesNotMatch(first.err, /decided on/);
  const second = sync(h, ask, { agent: 'a2', cwd: app });
  assert.equal(second.out.trim(), 'yes');
  assert.match(flat(second.err), /decided on \d\d-\d\d by a1: yes/, 'a decision born from a question is cited');
});

test('a question asked again and answered takes back the decision it would have been answered from', t => {
  const h = tmp(t), app = gitProject(t);
  sync(h, ['answer', sync(h, ['question', ...ONE_WAY], { agent: 'a1', cwd: app }).out.trim(), 'no'], PERSON);
  const id = sync(h, ['question', ...ONE_WAY, '--again'], { agent: 'a2', cwd: app }).out.trim();
  assert.equal(sync(h, ['answer', id, 'yes'], PERSON).code, 0);
  assert.deepEqual(kept(h).map(d => [d.id, d.answer]), [[2, 'yes']], 'only the newer answer stands');
  assert.match(kept(h, '--all').find(d => d.id === 1).revoked.why, /answered again: decision 2/);
  assert.equal(sync(h, ['question', ...ONE_WAY], { agent: 'a3', cwd: app }).out.trim(), 'yes');
});

test('decide refuses a decision without a sentence or a reason', t => {
  const h = tmp(t);
  assert.equal(sync(h, ['decide', 'pg16'], {}).code, 2);
  assert.match(sync(h, ['decide', 'use Postgres 16 for staging'], {}).err, /say why: -m "why"/);
  assert.deepEqual(kept(h), []);
});

test('a session in a project with decisions hears one line about them with its first dibs call; one elsewhere hears nothing more', t => {
  const h = tmp(t), app = gitProject(t), other = gitProject(t);
  let n = 0;
  // A new session each time: the rest of the rules come once a session, with its first dibs command.
  const start = cwd => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: `s${++n}`, tool_name: 'Bash', tool_input: { command: 'dibs mine' }, cwd }),
      encoding: 'utf8', env: { ...process.env, DIBS_HOME: h } });
    return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  };
  const bare = start(app);
  assert.doesNotMatch(bare, /decision/);
  sync(h, ['decide', 'use Postgres 16 for staging', '-m', 'matches production'], { ...PERSON, cwd: app });
  sync(h, ['decide', 'keep every API response under 200 kilobytes, compressed or not, on every route', '-m', 'phones'], { ...PERSON, cwd: app });
  const told = start(app);
  const line = told.split('\n').filter(l => /decision/.test(l));
  assert.equal(line.length, 1);
  assert.match(line[0], /^- 2 decisions already made for this project, latest "keep every API response under 200 kilobytes, compressed or \.\.\.": see `dibs decisions --project` before asking\.$/);
  assert.ok(line[0].length < 180, `one short line: ${line[0].length}`);
  assert.equal(start(other), bare, 'another project hears nothing more');
  sync(h, ['decisions', 'revoke', '1'], PERSON);
  sync(h, ['decisions', 'revoke', '2'], PERSON);
  assert.equal(start(app), bare, 'revoked ones are not mentioned');
});

test('the page and a paired phone read the decisions; revoking one needs a device that may act', async () => {
  const r = await web.api({ method: 'GET', path: '/api/decisions' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(Array.isArray(r.json.decisions));
  assert.equal(web.remoteAccess('GET', '/api/decisions', false), null, 'a look-only phone may read them');
  assert.equal(web.remoteAccess('POST', '/api/decisions/3/revoke', false), 'look');
  assert.equal(web.remoteAccess('POST', '/api/decisions/3/revoke', true), null);
  const bad = await web.api({ method: 'POST', path: '/api/decisions/abc/revoke', body: {} });
  assert.equal(bad.status, 400);
});
