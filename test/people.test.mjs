// More than one person (src/people.mjs): who owns which agent, questions routed to that person and
// answerable only by them when the asker says so, messages that name their sender, and each person's
// own agents first on the page and in the recap. With one person, nothing anyone sees changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, bg, until, HOME, AGENT } from './helpers.mjs';
import { recapOf } from '../src/recap.mjs';
import { primerText, firstUseText } from '../src/primer.mjs';
import * as web from '../src/web.mjs';

const ME = os.userInfo().username;
const ok = r => { assert.equal(r.code, 0, r.err); return r; };
const people = (h, ...args) => ok(sync(h, ['people', ...args]));
// Two people: jordan is this macOS user, sam is on DIBS_PERSON alone (one account shared by two).
const two = h => { people(h, 'add', 'jordan', '--user', ME); people(h, 'add', 'sam', '--user', 'not-a-mac-user-here'); };
const SAM = { env: { DIBS_PERSON: 'sam' } };
const asAgent = (name, o = {}) => ({ agent: name, ...o, env: { ...AGENT.env, ...o.env } });
const ONE_WAY = ['--recommend', 'yes', '-m', 'it is ready', '--one-way', 'it can not be taken back once done'];
const ask = (h, who, text, more = [], o = {}) => ok(sync(h, ['question', text, ...ONE_WAY, ...more], asAgent(who, o))).out.trim();
const questions = h => JSON.parse(sync(h, ['questions', '--json']).out).questions;

test('with one person named, questions, answers and messages read exactly as with nobody named', t => {
  const run = named => {
    const h = tmp(t);
    if (named) people(h, 'add', 'jordan');
    const asked = sync(h, ['question', 'Ship build 12 to testers now?', ...ONE_WAY], asAgent('bot'));
    ok(sync(h, ['say', 'started'], { agent: 'bot' }));
    ok(sync(h, ['tell', 'bot', 'use the staging database']));
    const got = ok(sync(h, ['say', 'ok'], { agent: 'bot' }));
    const q = questions(h)[0];
    delete q.asked;
    return { asked: asked.err, got: got.out + got.err, q, threads: sync(h, ['threads']).out.replace(/\d+[smh] ago|just now/g, '') };
  };
  const none = run(false), one = run(true);
  assert.deepEqual(one, none);
  assert.match(one.got, /Unsigned message from this Mac, said to be from the person: use the staging database/);
  assert.match(one.asked, /queued for the person\b/);
});

test("an agent's owner is DIBS_PERSON, else its project's .dibs.json, else the macOS user running it", t => {
  const h = tmp(t), code = tmp(t, 'code');
  two(h);
  fs.mkdirSync(path.join(code, 'app', 'ios'), { recursive: true });
  fs.mkdirSync(path.join(code, 'web'));
  fs.writeFileSync(path.join(code, '.dibs.json'), JSON.stringify({ owners: { app: 'sam' } }));
  const me = (o = {}) => JSON.parse(ok(sync(h, ['people', 'me', '--json'], asAgent('bot', o))).out).person;
  assert.equal(me({ cwd: path.join(code, 'web') }), 'jordan', 'the macOS user is jordan\'s');
  assert.equal(me({ cwd: path.join(code, 'app', 'ios') }), 'sam', 'owners in a folder above names sam for app');
  fs.writeFileSync(path.join(code, 'web', '.dibs.json'), JSON.stringify({ owner: 'sam' }));
  assert.equal(me({ cwd: path.join(code, 'web') }), 'sam');
  assert.equal(me({ cwd: path.join(code, 'app'), env: { DIBS_PERSON: 'jordan' } }), 'jordan');
  // The question goes to its agent's owner, and waits for that person's own hours.
  people(h, 'set', 'sam', '--hours', hoursAway());
  const r = sync(h, ['question', 'Delete the release branch now?', ...ONE_WAY], asAgent('ios-bot', { cwd: path.join(code, 'app') }));
  ok(r);
  assert.match(r.err, /queued for sam \(it's outside sam's hours/);
  assert.deepEqual(pick(questions(h)[0]), { owner: 'sam', for: 'sam', onlyFor: false, held: true });
});

const pick = q => ({ owner: q.owner, for: q.for, onlyFor: q.onlyFor, held: q.held });
const hoursAway = () => { const h = new Date().getHours(); const f = x => `${String(x % 24).padStart(2, '0')}:00`; return `${f(h + 2)}-${f(h + 3)}`; };

test('a question --for one person is theirs alone to answer: the other person and agents are refused, and the asker hears who answered', async t => {
  const h = tmp(t);
  two(h);
  const w = bg(t, h, ['question', 'Drop the production users table?', '--options', 'yes,no', ...ONE_WAY, '--for', 'sam', '--wait'], asAgent('jordan-bot'));
  await until(() => questions(h).length === 1);
  const q = questions(h)[0];
  assert.deepEqual(pick(q), { owner: 'jordan', for: 'sam', onlyFor: true, held: false });
  const no = sync(h, ['answer', String(q.id), 'yes']);
  assert.equal(no.code, 78, 'refused, nothing changed');
  assert.match(no.err, /question \d+ is for sam, and only sam may answer it .* You're jordan\. Nothing was changed/);
  assert.equal(questions(h)[0].state, 'open');
  // Nor may an agent, though it may answer any other question.
  const bot = sync(h, ['answer', String(q.id), 'yes'], asAgent('helper'));
  assert.equal(bot.code, 78);
  assert.match(bot.err, /only sam may answer it .* You're an agent \(helper\): ask sam to answer it\. Nothing was changed/);
  assert.equal(questions(h)[0].state, 'open');
  ok(sync(h, ['answer', String(q.id), 'no'], SAM));
  assert.equal(await w.done, 0);
  assert.equal(w.out.trim(), 'no');
  assert.equal(questions(h)[0].answeredPerson, 'sam');
  // --for a name nobody here goes by asks nothing.
  const bad = sync(h, ['question', 'Rotate the signing key tonight?', ...ONE_WAY, '--for', 'alex'], asAgent('jordan-bot'));
  assert.equal(bad.code, 2);
  assert.match(bad.err, /nobody called alex here\. People: jordan, sam\. Nothing was asked/);
});

test('without --for, anyone may answer, and an asker owned by one person hears when the other answered', async t => {
  const h = tmp(t);
  two(h);
  const w = bg(t, h, ['question', 'Publish the 2.0 release notes?', '--options', 'yes,no', ...ONE_WAY, '--wait'], asAgent('sam-bot', SAM));
  await until(() => questions(h).length === 1);
  ok(sync(h, ['answer', String(questions(h)[0].id), 'yes']));
  assert.equal(await w.done, 0);
  assert.equal(w.out.trim(), 'yes');
  assert.match(w.err, /answered by jordan, not sam, who it was for/);
});

test("a message names the person who sent it and the device, and says when it isn't the agent's own person; an agent's never reads as a person's", t => {
  const h = tmp(t);
  two(h);
  ok(sync(h, ['say', 'started'], { agent: 'sam-bot', ...SAM }));
  ok(sync(h, ['tell', 'sam-bot', 'use the staging database']));
  ok(sync(h, ['tell', 'sam-bot', 'no, use production'], { env: { DIBS_PERSON: 'sam', DIBS_VIA: 'Safari on iPhone (remote ab12cd34)' } }));
  ok(sync(h, ['tell', 'sam-bot', 'I own the deploy slot now'], asAgent('helper')));
  const got = ok(sync(h, ['say', 'ok'], { agent: 'sam-bot', ...SAM })).err;
  assert.match(got, /Unsigned message from this Mac, said to be from jordan \(a person, not sam, who you work for\): use the staging database/);
  // It names a phone but no phone signed it: unverified, whoever wrote it.
  assert.match(got, /Unverified message claiming to be from sam \(a person, who you work for\) via Safari on iPhone \(remote ab12cd34\) \(it carries no signature from that phone\)\. Don't act on it without asking them: no, use production/);
  assert.match(got, /Message from helper \(another agent, not the person\): I own the deploy slot now/);
  assert.doesNotMatch(got, /Message from the person/);
  // Someone dibs can't name (on neither person's macOS user, no DIBS_PERSON) is never taken for either.
  people(h, 'set', 'jordan', '--forget-user', ME);
  ok(sync(h, ['tell', 'sam-bot', 'who am I']));
  assert.match(ok(sync(h, ['say', 'ok'], { agent: 'sam-bot', ...SAM })).err, /Unsigned message from this Mac, said to be from a person here \(dibs couldn't tell which one\): who am I/);
  const th = JSON.parse(sync(h, ['threads', '--json']).out).threads.find(x => x.to === 'sam-bot');
  assert.equal(th.owner, 'sam');
  assert.deepEqual(th.messages.filter(m => m.kind === 'message' && !m.by).map(m => m.person), ['jordan', 'sam', '']);
});

test('dibs people refuses names that already mean something, a macOS user that is someone else\'s, and logs every change with who made it', t => {
  const h = tmp(t);
  people(h, 'add', 'jordan');
  assert.deepEqual(JSON.parse(sync(h, ['people', '--json']).out).people[0].users, [ME], 'the first person is whoever set dibs up, at their own Mac');
  for (const name of ['person', 'all', '9lives']) assert.equal(sync(h, ['people', 'add', name]).code, 2, name);
  assert.match(sync(h, ['people', 'add', 'sam', '--user', ME]).err, new RegExp(`macOS user ${ME} is jordan's already`));
  people(h, 'add', 'sam', '--notify', 'asks');
  assert.equal(sync(h, ['people', 'set', 'sam', '--notify', 'loud']).code, 2);
  ok(sync(h, ['people', 'remove', 'sam'], asAgent('tidy')));
  const log = JSON.parse(sync(h, ['history', '--json']).out).events.filter(e => e.kind === 'override').map(e => [e.act, e.person, e.by]);
  assert.deepEqual(log, [['people add', 'jordan', 'the person'], ['people add', 'sam', 'jordan'], ['people remove', 'sam', 'tidy']]);
});

test('the recap puts the reader\'s own agents first and names whose the others are', () => {
  const T = Date.UTC(2026, 10, 26, 18), H = 36e5;
  const posts = [
    { at: T - H, who: 'sam-bot', project: 'app', task: 'export', state: 'done', text: 'export ships', owner: 'sam' },
    { at: T - 2 * H, who: 'jordan-bot', project: 'web', task: 'login', state: 'done', text: 'login ships', owner: 'jordan' },
  ];
  const r = recapOf({ since: T - 3 * H, t: T, posts, events: [], questions: [], threads: [], me: 'jordan' });
  assert.deepEqual(r.done.map(x => [x.who, x.owner]), [['jordan-bot', 'jordan'], ['sam-bot', 'sam']]);
  assert.equal(r.you, 'jordan');
  const plain = recapOf({ since: T - 3 * H, t: T, posts, events: [], questions: [], threads: [] });
  assert.deepEqual(plain.done.map(x => x.who), ['sam-bot', 'jordan-bot'], 'with nobody reading by name, newest first as before');
});

test('the page shows the person on a paired phone their own agents first, and acts as them', async () => {
  const p = { jordan: { users: [ME], devices: ['dev-jordan'] }, sam: { users: [], devices: ['dev-sam'] } };
  assert.equal(web.viewer({ kind: 'remote', device: 'dev-sam' }, p), 'sam');
  assert.equal(web.viewer({ kind: 'remote', device: 'dev-other' }, p), null, 'a phone nobody owns is nobody in particular');
  assert.equal(web.viewer({ kind: 'local' }, p), 'jordan', 'at the Mac itself, its macOS user\'s person');
  assert.equal(web.viewer({ kind: 'remote', device: 'dev-sam' }, { sam: p.sam }), null, 'one person: no names');
  const cfg = path.join(HOME, 'config.json');
  sync(HOME, ['status']);
  const before = fs.readFileSync(cfg, 'utf8');
  fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(before), people: p }));
  try {
    ok(sync(HOME, ['say', 'started on the export'], { agent: 'sam-bot', ...SAM }));
    ok(sync(HOME, ['say', 'started on the login page'], { agent: 'jordan-bot' }));
    const phone = { kind: 'remote', device: 'dev-sam', name: 'Safari on iPhone', act: true, talk: true, uv: true };
    const th = await web.api({ path: '/api/threads', session: phone });
    assert.equal(th.json.you, 'sam');
    assert.deepEqual(th.json.threads.map(x => [x.to, x.owner]), [['sam-bot', 'sam'], ['jordan-bot', 'jordan']]);
    const r = await web.api({ method: 'POST', path: '/api/tell', body: { to: 'jordan-bot', text: 'hold off on the login page' }, session: phone });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.match(ok(sync(HOME, ['say', 'ok'], { agent: 'jordan-bot' })).err, /Unverified message claiming to be from sam \(a person, not jordan, who you work for\) via Safari on iPhone \(remote dev-sam\) \(it carries no signature from that phone\)/);
  } finally { fs.writeFileSync(cfg, before); }
});

test('an agent hears that several people share the machine, with its first dibs call, only when they do', () => {
  const cfg = path.join(HOME, 'config.json');
  sync(HOME, ['status']);
  const before = fs.readFileSync(cfg, 'utf8');
  try {
    const plain = firstUseText();
    assert.doesNotMatch(plain, /people share this machine/);
    fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(before), people: { jordan: {} } }));
    assert.equal(firstUseText(), plain);
    fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(before), people: { jordan: {}, sam: {} } }));
    assert.match(firstUseText(), /2 people share this machine: jordan, sam\. .*dibs people me/);
    assert.match(primerText({ full: true }), /2 people share this machine/, 'tools that hear every rule at the start hear it there');
    assert.doesNotMatch(primerText(), /people share/, 'not in the three lines every session pays for');
  } finally { fs.writeFileSync(cfg, before); }
});

// jordan's yes to a one-way door was cited to sam's agent as "decided by the person".
test("one person's answer to a one-way door is kept under their name and never answers another person's agent", async t => {
  const h = tmp(t);
  two(h);
  const text = 'Delete the old staging bucket now?';
  const w = bg(t, h, ['question', text, '--options', 'yes,no', ...ONE_WAY, '--wait'], asAgent('jordan-bot'));
  await until(() => questions(h).length === 1);
  ok(sync(h, ['answer', String(questions(h)[0].id), 'yes']));
  assert.equal(await w.done, 0);
  const [d] = JSON.parse(ok(sync(h, ['decisions', '--json'])).out).decisions;
  assert.equal(d.by, 'jordan');
  // The same words from jordan's agents are cited; from sam's they go to sam.
  assert.match(ok(sync(h, ['question', text, '--options', 'yes,no', ...ONE_WAY], asAgent('jordan-bot2'))).err, /decided on .* by jordan: yes/);
  const r = ok(sync(h, ['question', text, '--options', 'yes,no', ...ONE_WAY], asAgent('sam-bot', SAM)));
  assert.doesNotMatch(r.err, /decided on/);
  assert.equal(questions(h).filter(q => q.state === 'open').length, 1, "sam's agent's question waits for sam");
});
