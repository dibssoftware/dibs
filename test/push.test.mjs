// Notifications on the person's phone (src/push.mjs, and the sign-up in src/relay.mjs): only a
// paired phone signs itself up, what reaches the person goes out once per phone however much came
// at once, sealed so the relay and Apple read none of it, the person's hours hold it, and a token
// Apple calls dead is forgotten.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { HOME, sync } from './helpers.mjs';
import * as relay from '../src/relay.mjs';
import * as web from '../src/web.mjs';
import { pusher, openPush, sealPush, describe } from '../src/push.mjs';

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
  for (const word of ['Delete the staging', 'staging backup', 'push-asker', 'yes', '41 GB']) assert.ok(!sent[0].includes(word), `the relay would see "${word}"`);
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
