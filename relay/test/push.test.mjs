// Notifications through APNs (src/push.js): which phones a Mac may reach, the provider token Apple
// checks, and what happens to a dead token. On a Map standing in for a machine object's storage,
// and a fetch standing in for Apple.
//   node --test test/push.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { bind, prune, deliver, providerToken, forgetToken, items, helloToken, payload, FALLBACK, TOPIC } from '../src/push.js';

function store() {
  const m = new Map();
  return {
    m,
    get: async k => m.get(k),
    put: async (k, v) => { m.set(k, v); },
    delete: async k => { m.delete(k); },
    list: async ({ prefix }) => new Map([...m].filter(([k]) => k.startsWith(prefix))),
  };
}
const apnsKey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const env = { APNS_KEY: apnsKey.privateKey.export({ type: 'pkcs8', format: 'pem' }), APNS_KEY_ID: 'ABC123DEFG', APNS_TEAM_ID: 'A1B2C3D4E5' };
const hash = () => crypto.randomBytes(16).toString('base64url');
const tok = () => crypto.randomBytes(32).toString('hex');
const box = () => crypto.randomBytes(300).toString('base64url');

// Apple, answering every request with `answer(url)` and keeping what it was sent.
function apple(answer = () => ({ status: 200 })) {
  const sent = [];
  const fetcher = async (url, init) => {
    sent.push({ url, ...init });
    const a = answer(url);
    return new Response(a.reason ? JSON.stringify({ reason: a.reason }) : null, { status: a.status });
  };
  return { sent, fetcher };
}
const all = n => n;

test('a Mac reaches only a phone that told this machine its token: another Mac naming the same phone is refused', async () => {
  const mine = store(), theirs = store();
  const h = hash(), t = tok();
  // The phone proved itself on this Mac's machine object and gave its token there.
  await bind(mine, h, { tok: t, sb: false });
  const { sent, fetcher } = apple();
  const ok = await deliver({ env, storage: mine, mid: 'A', list: [{ h, tok: t, d: box() }], isRegistered: () => true, allow: all, fetcher });
  assert.deepEqual(ok.map(r => r.status), [200]);
  assert.equal(sent.length, 1);
  // Another Mac, even one that lists the phone's hash as its own and knows its APNs token, has nothing under it.
  const other = await deliver({ env, storage: theirs, mid: 'B', list: [{ h, tok: t, d: box() }], isRegistered: () => true, allow: all, fetcher });
  assert.deepEqual(other.map(r => r.status), [403]);
  assert.equal(sent.length, 1, 'nothing went to Apple');
});

test('a phone this Mac no longer lists, or a token other than the one the phone gave, is refused; an unpaired phone\'s token goes', async () => {
  const s = store(), h = hash(), t = tok();
  await bind(s, h, { tok: t, sb: false });
  const { sent, fetcher } = apple();
  const r1 = await deliver({ env, storage: s, mid: 'A', list: [{ h, tok: t, d: box() }], isRegistered: () => false, allow: all, fetcher });
  const r2 = await deliver({ env, storage: s, mid: 'A', list: [{ h, tok: tok(), d: box() }], isRegistered: () => true, allow: all, fetcher });
  assert.deepEqual([r1[0].status, r2[0].status], [403, 403]);
  assert.equal(sent.length, 0);
  await prune(s, () => false);
  assert.equal(s.m.size, 0);
});

test('the provider token is ES256 over the key id and team, and verifies against the APNs key', async () => {
  forgetToken();
  const t = Date.UTC(2026, 10, 25, 12);
  const jwt = await providerToken(env, t);
  const [h, c, sig] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'ABC123DEFG' });
  assert.deepEqual(JSON.parse(Buffer.from(c, 'base64url')), { iss: 'A1B2C3D4E5', iat: t / 1000 });
  const raw = Buffer.from(sig, 'base64url');
  assert.equal(raw.length, 64, 'r || s, as JWS wants, not DER');
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: apnsKey.publicKey, dsaEncoding: 'ieee-p1363' }, raw));
  // Kept for most of an hour, then made again.
  assert.equal(await providerToken(env, t + 30 * 60e3), jwt);
  assert.notEqual(await providerToken(env, t + 50 * 60e3), jwt);
});

test('what Apple gets: the token\'s host, the app\'s topic, fixed words, the sealed box and nothing else', async () => {
  forgetToken();
  const s = store(), h = hash(), t = tok(), d = box();
  await bind(s, h, { tok: t, sb: true });
  const { sent, fetcher } = apple();
  await deliver({ env, storage: s, mid: 'MID', list: [{ h, tok: t, d }], isRegistered: () => true, allow: all, fetcher });
  assert.equal(sent[0].url, `https://api.sandbox.push.apple.com/3/device/${t}`);
  assert.equal(sent[0].headers['apns-topic'], TOPIC);
  assert.equal(sent[0].headers['apns-push-type'], 'alert');
  assert.match(sent[0].headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  assert.equal(sent[0].body, payload(d, 'MID'));
  assert.deepEqual(JSON.parse(sent[0].body), { aps: { alert: FALLBACK, 'mutable-content': 1, sound: 'default' }, d, m: 'MID' });
});

test('410 from Apple: the token is dropped here and the Mac hears it\'s gone; other phones still get theirs', async () => {
  const s = store(), dead = hash(), live = hash(), td = tok(), tl = tok();
  await bind(s, dead, { tok: td, sb: false });
  await bind(s, live, { tok: tl, sb: false });
  const { fetcher } = apple(url => (url.endsWith(td) ? { status: 410, reason: 'Unregistered' } : { status: 200 }));
  const r = await deliver({ env, storage: s, mid: 'A', list: [{ h: dead, tok: td, d: box() }, { h: live, tok: tl, d: box() }], isRegistered: () => true, allow: all, fetcher });
  assert.deepEqual(r, [{ h: dead, status: 410, reason: 'Unregistered', gone: true }, { h: live, status: 200 }]);
  assert.ok(!s.m.has(`apns:${dead}`));
  assert.ok(s.m.has(`apns:${live}`));
});

test('past its budget a Mac\'s pushes are refused, and a relay without the APNs key says so', async () => {
  const s = store(), h1 = hash(), h2 = hash(), t1 = tok(), t2 = tok();
  await bind(s, h1, { tok: t1, sb: false });
  await bind(s, h2, { tok: t2, sb: false });
  const { sent, fetcher } = apple();
  const r = await deliver({ env, storage: s, mid: 'A', list: [{ h: h1, tok: t1, d: box() }, { h: h2, tok: t2, d: box() }], isRegistered: () => true, allow: () => 1, fetcher });
  assert.deepEqual(r.map(x => x.status), [200, 429]);
  assert.equal(sent.length, 1);
  const none = await deliver({ env: {}, storage: s, mid: 'A', list: [{ h: h1, tok: t1, d: box() }], isRegistered: () => true, allow: all, fetcher });
  assert.equal(none[0].status, 503);
});

test('only well-formed push messages and hello tokens are taken', () => {
  const good = { h: hash(), tok: tok(), d: box() };
  assert.deepEqual(items({ n: [good] }), [good]);
  for (const bad of [{}, { n: [] }, { n: Array(9).fill(good) }, { n: [{ ...good, tok: 'XYZ' }] }, { n: [{ ...good, d: 'x'.repeat(3001) }] }, { n: [{ ...good, h: 'short' }] }, { n: [{ ...good, d: 'has spaces' }] }])
    assert.equal(items(bad), null, JSON.stringify(bad).slice(0, 80));
  assert.deepEqual(helloToken({ apns: good.tok }), { tok: good.tok, sb: false });
  assert.deepEqual(helloToken({ apns: good.tok, sb: true }), { tok: good.tok, sb: true });
  assert.equal(helloToken({ apns: 'not hex' }), null);
  assert.equal(helloToken({}), null);
});
