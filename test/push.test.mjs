// Notifications on the person's phone (src/push.mjs, and the sign-up in src/relay.mjs): only a
// paired phone signs itself up, what reaches the person goes out once per phone however much came
// at once, sealed so the relay and Apple read none of it, the person's hours hold it, and a token
// Apple calls dead is forgotten.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { HOME, sync } from './helpers.mjs';
import * as relay from '../src/relay.mjs';
import * as web from '../src/web.mjs';
import { pusher, openPush, sealPush, describe, askOf } from '../src/push.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'web', 'transport.js'), 'utf8'), { filename: 'transport.js' });
const B = globalThis.dibsTransport._internals;

function memStore() {
  const m = new Map();
  return { get: async k => m.get(k), put: async r => { m.set(r.mid, r); }, all: async () => [...m.values()], remove: async k => { m.delete(k); }, m };
}
// A tab's channel to this Mac through a relay that passes everything on.
function wire(call = r => web.api(r)) {
  const inbox = [], waiters = [];
  let closed = null;
  const ch = crypto.randomBytes(16).toString('base64url');
  const deliver = b => { const w = waiters.shift(); w ? w.resolve(new Uint8Array(b)) : inbox.push(new Uint8Array(b)); };
  const shut = why => { if (closed) return; closed = Object.assign(new Error(why), { code: 'closed' }); for (const w of waiters.splice(0)) w.reject(closed); };
  const mac = relay.macPeer({ send: (c, b) => deliver(Buffer.from(b)), kick: (c, why) => shut(why), call });
  mac.open(ch);
  return {
    send: b => { if (!closed) mac.data(ch, Buffer.from(b)); },
    recv: () => (inbox.length ? Promise.resolve(inbox.shift()) : closed ? Promise.reject(closed) : new Promise((resolve, reject) => waiters.push({ resolve, reject }))),
    close: why => { shut(why); mac.gone(ch); },
  };
}
async function phone(o = {}) {
  const chan = wire();
  const rec = await B.pair(chan, B.parseLink(`#${new URL(relay.newPairing(o).link).hash.slice(1)}`), 'dibs app on iPhone', memStore());
  chan.close('done');
  return { rec, session: await B.open(wire(), rec) };
}
const apns = () => crypto.randomBytes(32).toString('hex');
const pushKey = () => crypto.randomBytes(32);
const device = did => relay.devices().find(d => d.id === did);
async function signedUp() {
  const p = await phone();
  const key = pushKey(), tok = apns();
  const r = await p.session.request('POST', '/api/push', { token: tok, key: key.toString('base64url') });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return { ...p, key, tok };
}
const ask = (agent, text, more = []) => {
  const r = sync(HOME, ['question', text, '--options', 'yes,no', '--recommend', 'yes', '-m', 'it looks ready', '--one-way', 'it can not be taken back once done', ...more], { agent });
  assert.equal(r.code, 0, r.err);
  return Number(r.out);
};
const say = (agent, text) => assert.equal(sync(HOME, ['say', text], { agent }).code, 0);
// A notifier on a clock the test moves, sending into a list.
function notifier() {
  let t = Date.now();
  const sent = [];
  const n = pusher({ mid: relay.keys().mid, phones: relay.pushPhones, forget: relay.forgetPush, send: s => { sent.push(s); return true; }, clock: () => t });
  const at = ms => { t += ms; return n.tick(); };
  // The notifier sees what's new on one tick and sends it once nothing more has come for 5 seconds.
  return { n, sent, at, settle: () => { at(100); at(6000); } };
}
// Whether a word is readable in a message to the relay: in its clear fields, or in what any string
// in it decodes to. The sealed and random fields (d, id, h, tok) are left out of the first look:
// "yes" turned up in their random base64 by chance in about 1 run in 100. Inside them only words
// of LONG letters or more are looked for, which chance never makes, and a seal that leaks shows
// the question's own words there, not just its "yes".
const OPAQUE = new Set(['d', 'id', 'h', 'tok']);
const LONG = 8;
function relaySees(text, word) {
  const strings = [];
  const clear = JSON.stringify(JSON.parse(text, (k, v) => {
    if (typeof v !== 'string') return v;
    strings.push(v);
    return OPAQUE.has(k) ? '' : v;
  }));
  if (clear.includes(word)) return true;
  if (word.length < LONG) return false;
  return text.includes(word) || strings.some(s => Buffer.from(s, 'base64url').includes(word) || Buffer.from(s, 'hex').includes(word));
}
const fresh = () => fs.rmSync(path.join(HOME, 'push.json'), { force: true });
const setHours = h => assert.equal(sync(HOME, ['hours', h], { env: { DIBS_OWNER: '1' } }).code, 0);
// Hours that leave out the present: they start two hours from now and last one.
const hoursAway = () => { const h = new Date().getHours(); const f = x => `${String(x % 24).padStart(2, '0')}:00`; return `${f(h + 2)}-${f(h + 3)}`; };

test('a phone signs up for notifications only for itself: never for another device, and never from the Mac\'s own page', async () => {
  const a = await phone(), b = await phone();
  const key = pushKey(), tok = apns();
  // A look-only phone may: notifications say only what it can already read.
  const r = await a.session.request('POST', '/api/push', { token: tok, key: key.toString('base64url'), did: b.rec.did });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(device(a.rec.did).push && { tok: device(a.rec.did).push.tok, key: device(a.rec.did).push.key }, { tok, key: key.toString('base64url') });
  assert.equal(device(b.rec.did).push, undefined, 'a body naming another device changes only the caller\'s');
  const local = await web.api({ method: 'POST', path: '/api/push', body: { token: tok, key: key.toString('base64url') } });
  assert.equal(local.status, 403);
  assert.equal(web.remoteAccess('POST', '/api/push', false), null, 'on the remote allow-list for every paired device');
  for (const bad of [{}, { token: 'not-hex', key: key.toString('base64url') }, { token: tok, key: 'short' }]) {
    assert.equal((await a.session.request('POST', '/api/push', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await a.session.request('POST', '/api/push', { off: true })).status, 200);
  assert.equal(device(a.rec.did).push, undefined);
});

test('a disk that fills twice in a day and an ask that comes back are told once', async () => {
  const p = await signedUp(), w = notifier(), file = path.join(HOME, 'push.json');
  w.settle();
  const x = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...x, seen: [...x.seen, 'disk-2026-12-25', 'a0123456789', 'q99999'] }));
  w.at(100); w.at(61e3);
  const seen = JSON.parse(fs.readFileSync(file, 'utf8')).seen;
  assert.ok(seen.includes('disk-2026-12-25') && seen.includes('a0123456789'));
  assert.ok(!seen.includes('q99999'), 'a settled question never comes back');
  relay.revoke(p.rec.did);
});

test('what reaches the person goes out once per phone, however much came at once, sealed so the relay reads none of it', async () => {
  fresh();
  setHours('off');
  const one = await signedUp(), two = await signedUp();
  const { sent, at } = notifier();
  at(0);
  const id = ask('push-asker', 'Delete the staging database tonight?');
  say('push-asker', 'staging backup finished, 41 GB');
  at(1000);
  assert.equal(sent.length, 0, 'it waits a moment for more');
  at(6000);
  assert.equal(sent.length, 1, 'one message to the relay');
  const m = JSON.parse(sent[0]);
  assert.equal(m.t, 'push');
  const ours = m.n.filter(x => [one.rec.did, two.rec.did].some(did => device(did).rth === x.h));
  assert.equal(ours.length, 2, 'one notification per phone');
  for (const word of ['Delete the staging', 'staging backup', 'push-asker', 'yes', '41 GB']) assert.ok(!relaySees(sent[0], word), `the relay would see "${word}"`);
  for (const p of [one, two]) {
    const x = m.n.find(y => y.h === device(p.rec.did).rth);
    assert.equal(x.tok, p.tok);
    const said = openPush(p.key, relay.keys().mid, p.rec.did, x.d);
    assert.equal(said.title, '1 question, 1 note');
    assert.match(said.body, /push-asker: Delete the staging database tonight\?\npush-asker: staging backup finished, 41 GB/);
    assert.equal(said.thread, 'push-asker');
    // Another phone's key doesn't open it.
    assert.throws(() => openPush(pushKey(), relay.keys().mid, p.rec.did, x.d));
  }
  // Read on the Mac or not, it went out once.
  at(60e3);
  assert.equal(sent.length, 1);
  // More notes right after: they wait for the gap, then go as one.
  for (const n of [1, 2, 3]) say('push-asker', `step ${n} of the migration done`);
  at(6000);
  assert.equal(sent.length, 1, 'a phone hears at most once every 30 seconds');
  at(30e3);
  assert.equal(sent.length, 2);
  const again = openPush(one.key, relay.keys().mid, one.rec.did, JSON.parse(sent[1]).n.find(y => y.h === device(one.rec.did).rth).d);
  assert.equal(again.title, '3 notes');
  assert.ok(id > 0);
});

test('one question alone says who asks, what, and its options, and opens that question', async () => {
  fresh();
  setHours('off');
  const p = await signedUp();
  const { sent, at, settle } = notifier();
  at(0);
  const id = ask('solo-asker', 'Ship build 123 to TestFlight now?');
  settle();
  const said = openPush(p.key, relay.keys().mid, p.rec.did, JSON.parse(sent[0]).n.find(y => y.h === device(p.rec.did).rth).d);
  assert.deepEqual({ ...said }, { v: 1, kind: 'question', title: 'solo-asker asks', body: 'Ship build 123 to TestFlight now?', q: String(id), thread: 'solo-asker', options: ['yes', 'no'] });
});

test('outside the person\'s hours a question waits for the morning, an urgent one goes now', async () => {
  fresh();
  const p = await signedUp();
  const { sent, at, settle } = notifier();
  at(0);
  setHours(hoursAway());
  ask('night-asker', 'Rotate the production signing key?');
  settle(); at(60e3);
  assert.equal(sent.length, 0, 'held: it is outside their hours');
  ask('night-asker', 'The disk is nearly full: stop the nightly backup?', ['-p', 'urgent']);
  settle();
  assert.equal(sent.length, 1);
  const said = openPush(p.key, relay.keys().mid, p.rec.did, JSON.parse(sent[0]).n.find(y => y.h === device(p.rec.did).rth).d);
  assert.match(said.body, /disk is nearly full/);
  // Hours start: the held one goes, once.
  setHours('off');
  settle(); at(30e3);
  assert.equal(sent.length, 2);
  const later = openPush(p.key, relay.keys().mid, p.rec.did, JSON.parse(sent[1]).n.find(y => y.h === device(p.rec.did).rth).d);
  assert.match(later.body, /Rotate the production signing key/);
  at(60e3);
  assert.equal(sent.length, 2);
});

test('nothing old goes out when notifications start, and nothing goes to a phone that never signed up', async () => {
  fresh();
  setHours('off');
  ask('old-asker', 'Was this asked before notifications were on?');
  const { sent, at, settle } = notifier();
  const p = await phone();
  at(0); at(60e3);
  assert.equal(sent.length, 0);
  ask('old-asker', 'And this one, asked after?');
  settle();
  assert.equal(sent.length, 1);
  assert.ok(!JSON.parse(sent[0]).n.some(x => x.h === device(p.rec.did).rth));
});

test('a token Apple calls dead is forgotten: that phone gets nothing more until it signs up again', async () => {
  fresh();
  setHours('off');
  const p = await signedUp();
  const { n, sent, at, settle } = notifier();
  at(0);
  ask('gone-asker', 'Merge the release branch into main?');
  settle();
  const h = device(p.rec.did).rth;
  assert.ok(JSON.parse(sent[0]).n.some(x => x.h === h));
  n.answer({ t: 'push-res', r: [{ h, status: 410, reason: 'Unregistered', gone: true }] });
  assert.equal(device(p.rec.did).push, undefined);
  ask('gone-asker', 'Tag the release as 2.0?');
  settle(); at(60e3);
  assert.ok(!sent.slice(1).some(s => JSON.parse(s).n.some(x => x.h === h)));
});

test('a box is padded, so its length says little about the words', () => {
  const key = pushKey();
  const short = sealPush(key, 'm', 'd', describe([{ kind: 'note', who: 'a', text: 'ok' }]));
  const longer = sealPush(key, 'm', 'd', describe([{ kind: 'note', who: 'a', text: 'x'.repeat(300) }]));
  assert.equal(short.length, longer.length);
});

test('an agent holding every new job tells the person\'s phone; the person\'s own hold doesn\'t', async () => {
  fresh();
  setHours('off');
  const p = await signedUp();
  const { sent, at, settle } = notifier();
  at(0);
  assert.equal(sync(HOME, ['halt', '--for', '7m', '-m', 'the build machine is rebooting'], { env: { DIBS_OWNER: '1' } }).code, 0);
  settle(); at(60e3);
  assert.equal(sent.length, 0);
  assert.equal(sync(HOME, ['halt', 'off'], { env: { DIBS_OWNER: '1' } }).code, 0);
  const r = sync(HOME, ['halt', '--for', '7m', '-m', 'deploy freeze until the fix lands'], { agent: 'freezer', env: { CLAUDECODE: '1' } });
  assert.equal(r.code, 0, r.err);
  settle();
  assert.equal(sent.length, 1);
  const said = openPush(p.key, relay.keys().mid, p.rec.did, JSON.parse(sent[0]).n.find(y => y.h === device(p.rec.did).rth).d);
  assert.equal(said.kind, 'halt');
  assert.match(said.title, /put new jobs on hold$/);
  assert.equal(said.body, 'deploy freeze until the fix lands');
  sync(HOME, ['halt', 'off'], { env: { DIBS_OWNER: '1' } });
});

const setAttention = n => assert.equal(sync(HOME, ['attention', n], { env: { DIBS_OWNER: '1' } }).code, 0);
const opened = (p, s) => openPush(p.key, relay.keys().mid, p.rec.did, JSON.parse(s).n.find(y => y.h === device(p.rec.did).rth).d);

test('past the attention budget only urgent questions buzz; the rest go as one batch once the hour has room', async () => {
  fresh();
  setHours('off');
  setAttention('1');
  try {
    const p = await signedUp();
    const { sent, at, settle } = notifier();
    at(0);
    ask('busy-asker', 'Rename the billing table to invoices?');
    settle();
    assert.equal(sent.length, 1);
    say('busy-asker', 'migration step 1 of 4 done');
    ask('busy-asker', 'Drop the old sessions table?');
    settle(); at(60e3); at(10 * 60e3);
    assert.equal(sent.length, 1, 'the hour\'s one notification is spent: they wait');
    ask('busy-asker', 'Production is down: roll back the release?', ['-p', 'urgent']);
    settle();
    assert.equal(sent.length, 2, 'an urgent question always goes');
    const urgent = opened(p, sent[1]);
    assert.match(urgent.body, /roll back the release/);
    assert.doesNotMatch(urgent.body, /sessions table|migration step/, 'only the urgent one');
    at(61 * 60e3);
    assert.equal(sent.length, 3, 'an hour on, what waited goes as one');
    const batch = opened(p, sent[2]);
    assert.equal(batch.title, '1 question, 1 note');
    assert.match(batch.body, /Drop the old sessions table\?/);
    assert.match(batch.body, /migration step 1 of 4 done/);
  } finally { setAttention('6'); }
});

test('what the person dealt with while over the budget never buzzes', async () => {
  fresh();
  setHours('off');
  setAttention('0');
  try {
    const p = await signedUp();
    const { sent, at, settle } = notifier();
    at(0);
    const id = ask('quiet-asker', 'Archive the 2024 logs bucket?');
    settle(); at(60e3);
    assert.equal(sent.length, 0, 'a cap of 0 lets only urgent questions through');
    assert.equal(sync(HOME, ['answer', String(id), 'yes'], { env: { DIBS_OWNER: '1' } }).code, 0);
    setAttention('off');
    settle(); at(60e3);
    assert.equal(sent.length, 0, 'answered on the Mac meanwhile: nothing to say');
    assert.ok(p);
  } finally { setAttention('6'); }
});

test('an agent setting a standing rule tells the person\'s phone; the person\'s own rule doesn\'t', async () => {
  fresh();
  setHours('off');
  const p = await signedUp();
  const { sent, at, settle } = notifier();
  at(0);
  assert.equal(sync(HOME, ['rules', 'add', '--about', 'pushes', '--answer', 'yes'], { env: { DIBS_OWNER: '1' } }).code, 0);
  settle(); at(60e3);
  assert.equal(sent.length, 0);
  const r = sync(HOME, ['rules', 'add', '--about', 'deploys', '--if', 'production', '--answer', 'yes'], { agent: 'ruler', env: { CLAUDECODE: '1' } });
  assert.equal(r.code, 0, r.err);
  settle();
  assert.equal(sent.length, 1);
  const said = opened(p, sent[0]);
  assert.equal(said.kind, 'rule');
  assert.equal(said.title, 'ruler set a standing rule');
  assert.equal(said.body, 'about deploys, if it says "production": yes');
  for (const x of JSON.parse(sync(HOME, ['rules', '--json']).out).rules) sync(HOME, ['rules', 'remove', x.id], { env: { DIBS_OWNER: '1' } });
});

test('with two people, each phone hears its own person\'s agents and what is everyone\'s; a phone nobody owns hears only what is everyone\'s', async () => {
  fresh();
  setHours('off');
  const jordan = await signedUp(), sam = await signedUp(), nobody = await signedUp();
  const people = (...args) => { const r = sync(HOME, ['people', ...args], { env: { DIBS_OWNER: '1' } }); assert.equal(r.code, 0, r.err); };
  people('add', 'jordan', '--user', os.userInfo().username, '--device', jordan.rec.did.slice(0, 12));
  people('add', 'sam', '--user', 'not-a-mac-user-here', '--device', sam.rec.did.slice(0, 12), '--notify', 'asks');
  try {
    const { sent, at, settle } = notifier();
    at(0);
    const asSam = { env: { DIBS_PERSON: 'sam' } };
    ask('jordan-bot', 'Deploy the marketing site to production?');
    const r = sync(HOME, ['question', 'Drop the old analytics table now?', '--recommend', 'no', '-m', 'nothing reads it', '--one-way', 'the rows are gone for good'], { agent: 'sam-bot', ...asSam });
    assert.equal(r.code, 0, r.err);
    assert.equal(sync(HOME, ['say', 'analytics export finished'], { agent: 'sam-bot', ...asSam }).code, 0);
    settle();
    assert.equal(sent.length, 1);
    const n = JSON.parse(sent[0]).n;
    const heard = p => { const x = n.find(y => y.h === device(p.rec.did).rth); return x ? openPush(p.key, relay.keys().mid, p.rec.did, x.d) : null; };
    const k = heard(jordan), s = heard(sam), all = heard(nobody);
    assert.equal(k.title, 'jordan-bot asks');
    assert.doesNotMatch(JSON.stringify(k), /analytics/, "sam's agent's question never reaches jordan's phone");
    // sam asked for questions only: the note doesn't buzz.
    assert.equal(s.title, 'sam-bot asks');
    assert.equal(s.body, 'Drop the old analytics table now?');
    assert.equal(all, null, 'a phone nobody owns hears no one person\'s agents');
    // An agent's hold on new jobs is everyone's: the unowned phone hears it, sam (questions only) doesn't.
    const halt = sync(HOME, ['halt', '--for', '7m', '-m', 'the build machine is rebooting'], { agent: 'freezer', env: { CLAUDECODE: '1' } });
    assert.equal(halt.code, 0, halt.err);
    settle(); at(30e3);
    assert.equal(sent.length, 2);
    const n2 = JSON.parse(sent[1]).n;
    const heard2 = p => { const x = n2.find(y => y.h === device(p.rec.did).rth); return x ? openPush(p.key, relay.keys().mid, p.rec.did, x.d) : null; };
    assert.equal(heard2(nobody).kind, 'halt');
    assert.equal(heard2(jordan).kind, 'halt');
    assert.equal(heard2(sam), null);
  } finally {
    sync(HOME, ['halt', 'off'], { env: { DIBS_OWNER: '1' } });
    people('remove', 'sam');
    people('remove', 'jordan');
  }
});

test('a phone paired for a person is theirs from its first connection; a name nobody here goes by pairs nothing', async () => {
  const people = (...args) => { const r = sync(HOME, ['people', ...args], { env: { DIBS_OWNER: '1' } }); assert.equal(r.code, 0, r.err); };
  people('add', 'jordan', '--user', os.userInfo().username);
  people('add', 'sam', '--user', 'not-a-mac-user-here');
  try {
    const p = await phone({ person: 'sam' });
    const list = JSON.parse(sync(HOME, ['people', '--json']).out).people;
    assert.deepEqual(list.map(x => [x.name, x.devices]), [['jordan', []], ['sam', [p.rec.did]]]);
    const bad = sync(HOME, ['connect', '--phone', '--for', 'alex'], { env: { DIBS_OWNER: '1' } });
    assert.equal(bad.code, 2);
    assert.match(bad.err, /nobody called alex here\. People: jordan, sam\./);
  } finally {
    people('remove', 'sam');
    people('remove', 'jordan');
  }
});

// w2: a question whose ask came last ("...hard cap $250. Yes or no?") reached the phone cut before
// the ask, with Yes and No under it.
test('a long question notification leads with what it asks, so its buttons never sit under text cut before the question', () => {
  const gpu = 'Solver: the new engine is 22x faster on 3-player rivers, 9x on 3-player turns, only 2x on 4-player. Same answers as before.\n\n'
    + 'GPU, your call: the plan is 2 cheap GPUs (RTX 4090) at $0.89/hour each for 7 days, about 7,400 spots from real app hands. About $230 total, hard cap $250. '
    + 'Day 1 is a ~$2 test that stops everything if the answers don\'t match this Mac or it isn\'t 3x faster. Yes or no?';
  const one = describe([{ kind: 'question', who: 'd5', text: gpu, q: '4', options: ['Yes', 'No'] }]);
  assert.match(one.body, /^GPU, your call: the plan is 2 cheap GPUs/);
  assert.match(one.body, /\nSolver: the new engine/);
  assert.deepEqual(one.options, ['Yes', 'No']);
  // Short ones read as written; notes aren't questions.
  assert.equal(describe([{ kind: 'question', who: 'a', text: 'Ship build 214 to the App Store?', q: '5', options: ['Yes', 'No'] }]).body, 'Ship build 214 to the App Store?');
  assert.match(describe([{ kind: 'note', who: 'a', text: gpu }]).body, /^Solver:/);
  // Several at once: a long question's line is its ask.
  const many = describe([{ kind: 'question', who: 'd5', text: 'Done. '.repeat(70) + 'Should I ship build 214 to TestFlight now?', q: '6' }, { kind: 'note', who: 'b', text: 'done' }]);
  assert.match(many.body, /^d5: Should I ship build 214 to TestFlight now\?/);
  assert.deepEqual(askOf('Rebuilt it.\n\nShould I merge **phoneui** into main?'), { context: 'Rebuilt it.', ask: 'Should I merge phoneui into main?' });
  assert.deepEqual(askOf('Tests pass on all three. Ship it?'), { context: '', ask: 'Tests pass on all three. Ship it?' });
});
