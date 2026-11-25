// Test vectors for the phone's port of the relay protocol (app/Phone/Relay), made by
// running the page's own code (web/transport.js) against the Mac's own code
// (src/relay.mjs macPeer) in a temp DIBS_HOME. The browser's randomness is fixed, so
// the Swift port, given the same bytes, has to send exactly what the page sent.
//
//   node app/PhoneTests/make-vectors.mjs app/PhoneTests/Fixtures/vectors.json
//
// DIBS_SRC=<checkout> takes both sides from another checkout: a dibs that knows
// --allow-talk (docs/relay.md "Talking from a phone") is needed for the talk vectors.
//
// The Mac's side is random on every run (its keys, its ephemeral key, the pairing
// secret), so the file changes each time it's made; every value in it is consistent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(process.env.DIBS_SRC || path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dibs-vectors-'));
process.env.DIBS_HOME = home;
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));

const relay = await import(path.join(root, 'src/relay.mjs'));
vm.runInThisContext(fs.readFileSync(path.join(root, 'web/transport.js'), 'utf8'));
const T = globalThis.dibsTransport._internals;
const subtle = globalThis.crypto.subtle;

const hex = b => Buffer.from(b).toString('hex');
const b64u = b => Buffer.from(b).toString('base64url');
const bytes = (n, start) => Uint8Array.from({ length: n }, (_, i) => (start + i * 7) & 0xff);

// The page's randomness, handed out in the order it asks.
const queue = [];
globalThis.crypto.getRandomValues = a => {
  const next = queue.shift();
  if (!next || next.length !== a.length) throw new Error(`unexpected random(${a.length})`);
  a.set(next);
  return a;
};

// Raw 32-byte seeds as keys, the way CryptoKit's rawRepresentation takes them.
const der = { Ed25519: '302e020100300506032b657004220420', X25519: '302e020100300506032b656e04220420' };
const jwkOf = (crv, seed) => crypto.createPrivateKey({ key: Buffer.concat([Buffer.from(der[crv], 'hex'), Buffer.from(seed)]), format: 'der', type: 'pkcs8' }).export({ format: 'jwk' });
async function keyPair(crv, seed, uses) {
  const j = jwkOf(crv, seed);
  return {
    privateKey: await subtle.importKey('jwk', j, { name: crv }, false, uses),
    publicKey: await subtle.importKey('raw', Buffer.from(j.x, 'base64url'), { name: crv }, true, crv === 'Ed25519' ? ['verify'] : []),
    pub: Buffer.from(j.x, 'base64url'),
  };
}
let nextX25519 = null;
const generateKey = subtle.generateKey.bind(subtle);
subtle.generateKey = (alg, ...rest) => (alg.name === 'X25519' && nextX25519 ? Promise.resolve(nextX25519) : generateKey(alg, ...rest));

// One tab's channel, wired straight to the Mac's peer: what the page sends goes to
// macPeer.data, what the Mac sends lands in the page's inbox. Both directions are recorded.
function wire(peer, ch, log) {
  const inbox = [], waiters = [];
  const deliver = b => { log.push({ to: 'phone', hex: hex(b) }); const w = waiters.shift(); w ? w(b) : inbox.push(b); };
  peer.routes.set(ch, deliver);
  peer.open(ch);
  return {
    send: b => { log.push({ to: 'mac', hex: hex(b) }); peer.data(ch, Buffer.from(b)); },
    recv: () => (inbox.length ? Promise.resolve(inbox.shift()) : new Promise(r => waiters.push(r))),
    close() {},
  };
}
const routes = new Map();
const answers = [];
const peer = relay.macPeer({
  send: (ch, b) => routes.get(ch)?.(new Uint8Array(b)),
  kick: () => {},
  admit: () => {},
  call: async req => { answers.push(req); return { status: 200, json: { echo: req.path, body: req.body, said: 'Sent to web-app. It gets it at its next step.' } }; },
});
peer.routes = routes;

const out = {};

// Encodings.
out.tx = { label: 'dibs-test', fields: ['abc', hex([0, 1, 2]), ''], kinds: ['s', 'h', 's'], hex: hex(T.tx('dibs-test', 'abc', Uint8Array.of(0, 1, 2), '')) };
out.b64u = ['', 'AA', 'AAE', 'AAEC', 'A', 'AB', 'AAE=', 'A+B/', '-_-_', 'AAECAw'].map(s => ({ s, hex: T.unb64u(s) ? hex(T.unb64u(s)) : null }));
out.normCode = ['7kqm-2xrp-9dht', ' 7KQM 2XRP 9DHT ', 'oil0-OIL1-abcd', 'ÉA'].map(s => ({ s, norm: T.normCode(s) }));
const samples = [
  { t: 'req', id: 1, method: 'GET', path: '/api/board', body: null },
  { to: 'web-app', text: 'Ship it "now", then \\ check /tmp\nok\ttab\u0001\u007f\u2028 \u00e9 \u65e5\u672c \ud834\udd1e' },
  { a: true, b: false, n: 0, m: -12, big: 1764000000000, arr: [1, 'x', null], o: {} },
];
out.json = samples.map(v => ({ json: JSON.stringify(v), padded: hex(T.pad(v)) }));

// Pairing, through the Mac's real dibs pair --remote.
const p = relay.newPairing({ talk: true });
if (!p.talk) throw new Error(`${root} has no dibs pair --remote --allow-talk; point DIBS_SRC at a checkout that does`);
const code = p.code.replace(/-/g, '');
const w = JSON.parse(fs.readFileSync(path.join(home, 'relay.json'), 'utf8'));
const box = w.pairs.at(-1).cb;
const viaCode = await T.codeLink(p.code.toLowerCase(), async () => ({ status: 200, json: async () => ({ box }) }));
const link = T.parseLink(`#p=${p.frag}`);
if (hex(viaCode.secret) !== hex(link.secret)) throw new Error('the code opened a different link');
out.link = {
  url: p.link, code, box, mid: link.mid, secret: hex(link.secret), fp: link.fp,
  ticket: await T.pairTicket(link),
  pid: hex(relay.pairId(Buffer.from(link.secret))), kp: hex(relay.pairKey(Buffer.from(link.secret))), kn: hex(relay.nameKey(Buffer.from(link.secret))),
  plain: `#p=${p.frag.replace(/\.t$/, '')}`,
  bad: ['#p=short', `#p=${p.frag}x`, `#p=${p.frag.replace(/\./g, ':')}`, `#p=${p.frag}.t`],
};

const devSeed = bytes(32, 11), rt = bytes(32, 101), nameIv = bytes(12, 51), nb1 = bytes(32, 201), tkIv = bytes(12, 91);
const dev = await keyPair('Ed25519', devSeed, ['sign']);
// The phone's talking key (a Secure Enclave key on the phone), sent sealed in pair1 as tk.
const p256 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const talkPub = p256.publicKey.export({ format: 'der', type: 'spki' }).subarray(-65);
const pairLog = [];
queue.push(rt, nameIv, nb1, tkIv);
const store = { put: async () => {} };
const rec = await T.pair(wire(peer, 'c1', pairLog), link, 'dibs app on iPhone', store, dev, { kind: 'raw', pub: b64u(talkPub) });
const pair1 = JSON.parse(Buffer.from(pairLog[0].hex, 'hex').subarray(1).toString('utf8'));
const t1 = T.tx('dibs-pair1-v1', link.mid, ...['pid', 'd', 'nb', 'name', 'tk'].map(k => Buffer.from(pair1[k], 'base64url')));
const stored = JSON.parse(fs.readFileSync(path.join(home, 'relay.json'), 'utf8')).devices[rec.did];
if (stored?.talk !== true || stored.tk?.pub !== b64u(talkPub)) throw new Error('the Mac did not keep the talking key');
out.pair = {
  name: 'dibs app on iPhone', deviceSeed: hex(devSeed), devicePub: hex(dev.pub), rt: hex(rt), nameIv: hex(nameIv), nb: hex(nb1),
  tkIv: hex(tkIv), talkPub: b64u(talkPub), t1: hex(t1), pair1, pair2: JSON.parse(Buffer.from(pairLog[1].hex, 'hex').subarray(1).toString('utf8')),
  record: { mid: rec.mid, m: rec.m, fp: rec.fp, did: rec.did, rt: rec.rt },
};

// A session, then calls on it: a read, a talk call without a signature, one with, and that one again.
const ephSeed = bytes(32, 77), nb2 = bytes(32, 33);
nextX25519 = await keyPair('X25519', ephSeed, ['deriveBits']);
queue.push(nb2);
const hsLog = [];
const s = await T.open(wire(peer, 'c2', hsLog), rec);
await s.confirmed;
const r1 = await s.request('GET', '/api/board?posts=0', null);
const r2 = await s.request('POST', '/api/tell', samples[1]);
// Talking (docs/relay.md "A talk call"): the body's fields sorted and written by hand, the digest
// D over the call, and an ECDSA P-256 signature with SHA-256 over D, raw r||s.
const talkBody = { to: 'web-app', text: 'Yes, ship it to /prod. \u00e9 "now"', urgent: true };
const B = relay.bodyBytes(talkBody);
const tt = Date.now();
const D = relay.talkDigest(rec.did, 'POST', '/api/tell', B, tt);
const sig = b64u(crypto.sign('sha256', D, { key: p256.privateKey, dsaEncoding: 'ieee-p1363' }));
const signedBody = { ...talkBody, uv: { t: tt, kind: 'raw', sig } };
const r3 = await s.request('POST', '/api/tell', signedBody);
const r4 = await s.request('POST', '/api/tell', signedBody);
const msgs = hsLog.map(x => Buffer.from(x.hex, 'hex'));
const hello1 = JSON.parse(msgs[0].subarray(1).toString('utf8'));
const hello2 = JSON.parse(msgs[1].subarray(1).toString('utf8'));
const hello3 = JSON.parse(msgs[2].subarray(1).toString('utf8'));
const M = Buffer.from(rec.m, 'base64url');
const th = T.tx('dibs-hs-v1', rec.mid, rec.did, dev.pub, Buffer.from(hello1.eb, 'base64url'), nb2, M, Buffer.from(hello2.em, 'base64url'), Buffer.from(hello2.nm, 'base64url'));
const sigM = Buffer.from(hello2.sig, 'base64url'), sigD = Buffer.from(hello3.sig, 'base64url');
const salt = crypto.createHash('sha256').update(T.tx('dibs-hs-keys-v1', th, sigM, sigD)).digest();
const ss = crypto.diffieHellman({
  privateKey: crypto.createPrivateKey({ key: jwkOf('X25519', ephSeed), format: 'jwk' }),
  publicKey: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: hello2.em }, format: 'jwk' }),
});
const hk = info => hex(crypto.hkdfSync('sha256', ss, salt, info, 32));
out.session = {
  ephSeed: hex(ephSeed), nb: hex(nb2), hello1, hello2, hello3,
  th: hex(th), hs3: hex(T.tx('dibs-hs3-v1', th, sigM)), salt: hex(salt),
  kB2M: hk('dibs-relay-v1 key b2m'), kM2B: hk('dibs-relay-v1 key m2b'), sid: hk('dibs-relay-v1 sid'),
  // In order after the handshake: the Mac's ready, then each call and its answer.
  frames: hsLog.slice(3).map(x => x.to === 'mac' ? { to: 'mac', hex: x.hex } : { to: 'phone', hex: x.hex }),
  calls: [{ method: 'GET', path: '/api/board?posts=0', body: null, res: r1 }, { method: 'POST', path: '/api/tell', body: samples[1], res: r2 }],
};
if (r2.status !== 403 || r3.status !== 200 || r4.status !== 403 || answers.length !== 2) throw new Error('the Mac answered differently than expected');
if (JSON.stringify(answers[1].body) !== JSON.stringify(talkBody)) throw new Error('the Mac passed on a different body');

out.talk = {
  did: rec.did, method: 'POST', path: '/api/tell', body: talkBody, bytes: B.toString('utf8'), t: tt,
  tx: hex(relay.tx('dibs-talk-v1', rec.did, 'POST', '/api/tell', crypto.createHash('sha256').update(B).digest(), String(tt))),
  digest: hex(D), sig, accepted: r3, replayed: r4,
};

fs.writeFileSync(process.argv[2] || '/dev/stdout', `${JSON.stringify(out, null, 1)}\n`);
process.exit(0);
