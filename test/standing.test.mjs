// Standing rules (src/rules.mjs): the person answers a kind of question once, and dibs answers it
// the same way after, saying which rule did. Matching is plain: the asker's --about, words, a time
// window. A rule that doesn't clearly cover a question leaves it to go the usual way.
import test from 'node:test';
import assert from 'node:assert/strict';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, bg, until, flat, PERSON, AGENT } from './helpers.mjs';
import * as web from '../src/web.mjs';

const person = (h, args) => { const r = sync(h, args, PERSON); assert.equal(r.code, 0, r.err); return r; };
const asks = (h, args, agent = 'shipper') => sync(h, ['question', ...args], { agent });
const list = h => JSON.parse(sync(h, ['questions', '--json'], { agent: 'viewer' }).out).questions;
const rules = h => JSON.parse(sync(h, ['rules', '--json'], { agent: 'viewer' }).out).rules;
const history = h => JSON.parse(sync(h, ['history', '--json'], { agent: 'viewer' }).out).events.filter(e => e.kind === 'override');
const DOOR = ['--options', 'yes,no', '--recommend', 'no', '-m', 'not sure the notes are done', '--one-way', 'testers get it at once and it can not be pulled'];
// Clock times n hours from now, for windows that hold now or leave it out.
const at = n => `${String((new Date().getHours() + 24 + n) % 24).padStart(2, '0')}:00`;

test('a rule answers a one-way door asked with its --about at once, says which rule did, and the person sees it', t => {
  const h = tmp(t);
  person(h, ['rules', 'add', '--about', 'testflight', '--answer', 'yes', '-m', 'TestFlight is for testers; always ship']);
  const r = asks(h, ['Upload build 12 to TestFlight now?', '--about', 'testflight', ...DOOR, '--wait']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'yes\n', 'the rule\'s answer, not the asker\'s recommendation, and no wait');
  assert.match(flat(r.err), /answered by the person's standing rule r1 \(about testflight: yes\), set by the person: nobody was asked/);
  const [q] = list(h);
  assert.deepEqual([q.state, q.answer, q.rule, q.about], ['decided', 'yes', 'r1', 'testflight']);
  assert.equal(rules(h)[0].hits, 1);
  assert.equal(rules(h)[0].lastQuestion, q.id);
  const e = history(h).find(x => x.act === 'decided');
  assert.deepEqual([e.rule, e.answer, e.by], ['r1', 'yes', 'rule r1 (set by the person)']);
  assert.match(sync(h, ['questions'], { agent: 'viewer' }).out, /answered by rule r1 "yes".*Upload build 12/);
  assert.match(sync(h, ['recap', '--since', '1h'], { agent: 'viewer', env: AGENT.env }).out, /Upload build 12 to TestFlight now\? -> yes \(your rule r1\)/);
  // Without --about, or about another kind, nothing changes: it reaches the person.
  assert.equal(asks(h, ['Upload build 13 to TestFlight now?', ...DOOR]).code, 0);
  assert.equal(asks(h, ['Upload build 14 to the store now?', '--about', 'appstore', ...DOOR]).code, 0);
  assert.deepEqual(list(h).filter(x => x.state === 'open').map(x => x.text), ['Upload build 13 to TestFlight now?', 'Upload build 14 to the store now?']);
});

test('a rule steps aside when its words, its unless words or its hours say it does not cover the question', t => {
  const h = tmp(t);
  person(h, ['rules', 'add', '--about', 'simulators', '--if', 'delete', '--unless', 'dibs-pool', '--answer', 'no']);
  person(h, ['rules', 'add', '--about', 'deploy', '--if', 'production', '--between', `${at(2)}-${at(4)}`, '--answer', 'no']);
  const sims = asks(h, ['Delete the simulator named Old iPhone 15?', '--about', 'simulators', ...DOOR]);
  assert.equal(sims.out, 'no\n', 'covered: it says delete and not dibs-pool');
  // Mentioned anywhere, even only in the asker's reasons, an unless word sends it the usual way.
  const pool = asks(h, ['Delete the simulator named Old iPhone 15 too?', '--about', 'simulators', '--options', 'yes,no', '--recommend', 'yes', '-m', 'it is a dibs-pool leftover', '--one-way', 'its data is gone for good after']);
  assert.match(pool.out, /^\d+\n$/, 'queued for the person, not answered');
  // "deletes" isn't "delete": whole words only.
  assert.match(asks(h, ['Should it be the one that deletes old builds?', '--about', 'simulators', ...DOOR]).out, /^\d+\n$/);
  // Outside its hours a rule answers nothing.
  assert.match(asks(h, ['Deploy the api to production now?', '--about', 'deploy', ...DOOR]).out, /^\d+\n$/);
  const why = sync(h, ['rules', 'test', 'Deploy the api to production now?', '--about', 'deploy'], { agent: 'viewer' });
  assert.equal(why.code, 1);
  assert.match(why.out, /no rule would answer it.*\n.*r2 .* steps aside: it's .*, outside/);
  // Hours that end or start at midnight read "after 22:00" or "before 02:00".
  const inside = sync(h, ['rules', 'test', 'Deploy the api to production now?', '--about', 'deploy', '--at', at(3)], { agent: 'viewer' });
  assert.equal(inside.code, 0, inside.out);
  assert.match(inside.out, /^r2 would answer no: about deploy, if it says "production", (between|after|before)/);
  const staging = sync(h, ['rules', 'test', 'Deploy the api to staging now?', '--about', 'deploy', '--at', at(3)], { agent: 'viewer' });
  assert.equal(staging.code, 1);
  assert.match(staging.out, /steps aside: the question doesn't say "production"/);
});

test('rules that cover a question and disagree answer neither, and a needs-you question is never a rule\'s', t => {
  const h = tmp(t);
  person(h, ['rules', 'add', '--about', 'deploy', '--answer', 'yes']);
  person(h, ['rules', 'add', '--about', 'deploy', '--if', 'friday', '--answer', 'no']);
  const r = asks(h, ['Deploy the web app on friday evening?', '--about', 'deploy', ...DOOR]);
  assert.match(r.out, /^\d+\n$/, 'queued for the person');
  assert.match(flat(r.err), /rules r1 \(yes\) and r2 \(no\) both cover this question and disagree, so neither answered it/);
  assert.deepEqual(list(h)[0].ruleClash, ['r1', 'r2']);
  const test = sync(h, ['rules', 'test', 'Deploy the web app on friday evening?', '--about', 'deploy'], { agent: 'viewer' });
  assert.equal(test.code, 1);
  assert.match(test.out, /r1 \(yes\) and r2 \(no\) both cover it and disagree/);
  // Not friday: only r1 covers it.
  assert.equal(asks(h, ['Deploy the web app this morning?', '--about', 'deploy', ...DOOR]).out, 'yes\n');
  // A rule can't sign in for the person.
  const needs = asks(h, ['Sign in to the deploy dashboard?', '--about', 'deploy', '--options', 'done,cant', '--recommend', 'done', '-m', 'the token expired', '--needs-you', 'sign in to Vercel in the bison tab']);
  assert.match(needs.out, /^\d+\n$/);
  // An answer the question doesn't offer is no answer to it.
  assert.match(asks(h, ['Which region should the deploy use?', '--about', 'deploy', '--options', 'east,west', '--recommend', 'east', '-m', 'closer', '--one-way', 'moving regions later loses the cache']).out, /^\d+\n$/);
});

test('a rule added while a question waits answers it when its agent comes back for it; removed, the kind goes to the person again', async t => {
  const h = tmp(t);
  const text = 'Upload build 20 to TestFlight now?';
  assert.match(asks(h, [text, '--about', 'testflight', ...DOOR]).out, /^\d+\n$/);
  person(h, ['rules', 'add', '--about', 'testflight', '--answer', 'yes']);
  const r = asks(h, [text, '--about', 'testflight', ...DOOR, '--wait', '--timeout', '5s']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'yes\n');
  assert.equal(sync(h, ['rules', 'remove', 'r1'], { agent: 'tidier', env: AGENT.env }).code, 0);
  assert.deepEqual(rules(h), []);
  const p = bg(t, h, ['question', 'Upload build 21 to TestFlight now?', '--about', 'testflight', ...DOOR, '--wait'], { agent: 'shipper' });
  await until(() => list(h).some(q => q.text === 'Upload build 21 to TestFlight now?' && q.waiting));
  const q = list(h).find(x => x.text === 'Upload build 21 to TestFlight now?');
  person(h, ['answer', String(q.id), 'no']);
  assert.equal(await p.done, 0, p.err);
  assert.equal(p.out, 'no\n');
  // Both changes are on the record, with who made them.
  const changes = history(h).filter(e => e.act === 'rule' || e.act === 'rule removed').map(e => [e.act, e.rule, e.by]);
  assert.deepEqual(changes, [['rule', 'r1', 'the person'], ['rule removed', 'r1', 'tidier']]);
});

test('a rule an agent set answers only two-way doors, and says so; a one-way door of its kind still goes to the person', t => {
  const h = tmp(t);
  const add = sync(h, ['rules', 'add', '--about', 'testflight', '--answer', 'yes'], { agent: 'eager', env: AGENT.env });
  assert.equal(add.code, 0);
  assert.match(flat(add.err), /two-way doors only: one-way doors still go to the person/);
  assert.doesNotMatch(flat(add.err), /one-way doors too/);
  assert.equal(rules(h)[0].byAgent, true);
  assert.match(sync(h, ['rules'], { agent: 'viewer' }).out, /set by an agent, not the person/);
  const r = asks(h, ['Upload build 30 to TestFlight now?', '--about', 'testflight', '--options', 'yes,no', '--recommend', 'no', '-m', 'not sure the notes are done']);
  assert.equal(r.out, 'yes\n');
  assert.match(flat(r.err), /answered by standing rule r\d+ .*set by eager, an agent, not the person/);
  assert.doesNotMatch(flat(r.err), /the person's standing rule/, "an agent's rule isn't the person's");
  const one = asks(h, ['Upload build 31 to TestFlight now?', '--about', 'testflight', ...DOOR]);
  assert.equal(one.code, 0, one.err);
  assert.match(flat(one.err), /queued for the person/);
  assert.deepEqual(list(h).filter(x => x.state === 'open').map(x => x.text), ['Upload build 31 to TestFlight now?']);
  const why = sync(h, ['rules', 'test', 'Upload build 32 to TestFlight now?', '--about', 'testflight', '--one-way', 'testers get it at once'], { agent: 'viewer' });
  assert.equal(why.code, 1);
  assert.match(flat(why.out), /eager, an agent, set it, and an agent's rule answers only what can be undone/);
});

test('rules are bad input checked: no --about, no --answer, a vague window, a bad --about on a question', t => {
  const h = tmp(t);
  assert.equal(sync(h, ['rules', 'add', '--answer', 'yes'], PERSON).code, 2);
  assert.equal(sync(h, ['rules', 'add', '--about', 'deploy'], PERSON).code, 2);
  assert.equal(sync(h, ['rules', 'add', '--about', 'deploy', '--answer', 'no', '--between', '18:00'], PERSON).code, 2);
  assert.equal(sync(h, ['rules', 'remove', 'r9'], PERSON).code, 1);
  assert.equal(asks(h, ['Upload build 40 to TestFlight now?', '--about', 'Test Flight', ...DOOR]).code, 2);
  assert.deepEqual(rules(h), []);
  // The same rule twice is one rule; the same conditions with the other answer replace it.
  person(h, ['rules', 'add', '--about', 'deploy', '--answer', 'no']);
  person(h, ['rules', 'add', '--about', 'deploy', '--answer', 'no']);
  person(h, ['rules', 'add', '--about', 'deploy', '--answer', 'yes']);
  assert.deepEqual(rules(h).map(r => [r.id, r.answer]), [['r2', 'yes']]);
});

test('a paired phone may read the rules; removing one needs --allow-actions and adding one needs a signed talk call', () => {
  assert.equal(web.remoteAccess('GET', '/api/rules', false), null);
  assert.equal(web.remoteAccess('POST', '/api/rules/r1/remove', false), 'look');
  assert.equal(web.remoteAccess('POST', '/api/rules/r1/remove', true), null);
  assert.equal(web.remoteAccess('POST', '/api/rules', true), 'talk');
  assert.equal(web.remoteAccess('POST', '/api/rules', true, true), null);
  assert.equal(web.remoteAccess('POST', '/api/attention', false), 'look');
  assert.equal(web.remoteAccess('POST', '/api/attention', true), null);
});

test('the page adds, lists and removes rules, and sets the attention budget, through the same commands', async () => {
  const add = await web.api({ method: 'POST', path: '/api/rules', body: { about: 'testflight', answer: 'yes', if: ['upload'], why: 'always ship to testers' } });
  assert.equal(add.status, 200, JSON.stringify(add.json));
  const s = await web.api({ path: '/api/rules' });
  const r = s.json.rules.find(x => x.about === 'testflight');
  assert.equal(r.says, 'about testflight, if it says "upload": yes');
  assert.equal((await web.api({ method: 'POST', path: '/api/rules', body: { about: 'Not A Kind', answer: 'yes' } })).status, 400);
  assert.equal((await web.api({ method: 'POST', path: '/api/attention', body: { perHour: 2 } })).status, 200);
  const set = await web.api({ path: '/api/settings' });
  assert.equal(set.json.attention, 2);
  assert.ok(set.json.rules.some(x => x.id === r.id));
  assert.equal((await web.api({ method: 'POST', path: `/api/rules/${r.id}/remove` })).status, 200);
  assert.ok(!(await web.api({ path: '/api/rules' })).json.rules.some(x => x.id === r.id));
  assert.equal((await web.api({ method: 'POST', path: '/api/attention', body: { perHour: 'off' } })).status, 200);
});
