// dibs relay: the person's dibs page from any browser, a phone included, through
// a relay that can't read or forge anything. The page at https://app.dibs.cc talks
// to this Mac over a WebSocket the relay (relay/ in this repo, a Cloudflare Worker)
// only forwards. Everything between the page and this Mac is end-to-end encrypted
// and authenticated, so whoever runs the relay sees opaque frames and their sizes.
//
// Keys, all made here on first use and kept in relay-keys.json (0600), never sent:
//   identity  Ed25519. Signs every session handshake. Browsers pin its fingerprint.
//   relay     Ed25519. Proves to the relay that this Mac owns its machine id, which
//             is a hash of this key. It opens no session and decrypts nothing.
//
// Pairing: `dibs pair --remote` prints https://app.dibs.cc/#p=<machine id>.<secret>.<fingerprint>.
// The fragment never reaches a server. The browser makes its own Ed25519 key, and
// both pairing messages carry an HMAC under a key derived from the 256-bit secret,
// so only someone holding the link can pair, and the browser checks this Mac's key
// against the fingerprint, so a relay that swaps keys is caught. One use, ten
// minutes, spent on success.
//
// Sessions: each browser connection runs a fresh X25519 exchange, signed by this
// Mac's identity key and the device's key over the whole transcript (forward
// secrecy, mutual authentication). HKDF gives one AES-256-GCM key per direction.
// Every frame carries a sequence number in its nonce and associated data, and must
// be exactly the next one: a replayed, dropped, reordered or altered frame closes
// the session. Frames are padded to fixed sizes so their lengths say little.
//
// The protocol, message by message, is written out in docs/relay.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './config.mjs';
import { die, now, log, sleep, dur } from './util.mjs';
import { makeAlive, singleInstance } from './proc.mjs';
import { underLock, commit } from './lock.mjs';
import { qr, render } from './qr.mjs';
import { logChange } from './owner.mjs';
import { remoteAccess, talkRoute, LOCAL_ONLY_TEXT, lookOnlyText, talkText, remoteMcp, MCP_ORIGIN, mcpCodes } from './web.mjs';
import { pusher } from './push.mjs';
import { giveDevice } from './people.mjs';
import { readJSON } from './durable.mjs';
import { renew } from './service.mjs';
import { PAGE, p256, bodyBytes, signatureOk, proofOf } from './signed.mjs';

export { PAGE, bodyBytes, talkDigest } from './signed.mjs';
export const RELAY = process.env.DIBS_RELAY_URL || 'wss://app.dibs.cc';
const KEYS = path.join(HOME, 'relay-keys.json');
const FILE = path.join(HOME, 'relay.json');
const LOCK = path.join(HOME, 'relay.lock');
// Writes take milliseconds: a holder still at it past this is stuck on something else.
const LOCK_WAIT = 5000;
export const STATUS = path.join(HOME, 'relay-status.json');
const PIDFILE = path.join(HOME, 'relay.pid');

const MIN = 6e4, HOUR = 36e5;
// Same as the local codes: long enough to walk to the phone, dead by the time a screenshot leaks.
const PAIR_LIFE = 10 * MIN;
// Pending links at once. A new one past this drops the oldest.
const MAX_PAIRS = 5;
// Wrong MACs a link takes before it's thrown away. Only someone without the secret sends one.
const PAIR_FAILS = 3;
// A session is re-keyed by reconnecting at least this often.
const SESSION_LIFE = 12 * HOUR;
// A browser that hasn't finished its handshake by then is dropped.
const HANDSHAKE_TIME = 20e3;
// Channels (browser tabs) at once; the relay caps them too.
const MAX_CHANNELS = 16;
// A call api() hasn't answered by then gets a 504, so a page never waits forever.
const CALL_TIME = 30e3;
// Pings keep the relay's idle timer and NATs happy, and tell a dead connection from a quiet one.
const PING_EVERY = 25e3;
const PONG_WAIT = 60e3;
const SLEPT = 15e3;
const BACKOFF_MIN = 1000, BACKOFF_MAX = 60e3;
// How often relay.json is checked for changes the relay must hear about. A stat and a read; cheap.
const TOKEN_SYNC = 1000;
// How often a Mac that belongs to an account looks for its new browsers waiting for the key.
const APPROVAL_POLL = 3000;
// Request frames are small; responses carry the board.
export const MAX_REQUEST = 64 * 1024;
export const BUCKETS = [1024, 4096, 16384, 65536, 262144, 1048576, 4194304];
const NAME_MAX = 60;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export const T_HS = 1, T_FRAME = 2;
const DIR_B2M = 1, DIR_M2B = 2;

export const b64u = b => Buffer.from(b).toString('base64url');
// Strict: only the base64url alphabet, and exactly the length expected, or null.
export function unb64u(s, len) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const b = Buffer.from(s, 'base64url');
  return b64u(b) === s && (len == null || b.length === len) ? b : null;
}
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const utf8 = s => Buffer.from(String(s), 'utf8');
// Every field length-prefixed after a label, so no two different transcripts encode the same.
export const tx = (label, ...fields) => Buffer.concat([label, ...fields].flatMap(f => { const b = Buffer.isBuffer(f) ? f : typeof f === 'string' ? utf8(f) : Buffer.from(f); return [u32(b.length), b]; }));
const sha = b => crypto.createHash('sha256').update(b).digest();
const hkdf = (ikm, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, utf8(info), n));
const rawPub = k => Buffer.from(k.export({ format: 'jwk' }).x, 'base64url');
const okp = (crv, raw) => crypto.createPublicKey({ key: { kty: 'OKP', crv, x: b64u(raw) }, format: 'jwk' });
export const machineId = relayPub => b64u(sha(Buffer.concat([utf8('dibs-mid-v1\0'), relayPub])).subarray(0, 16));
export const fingerprint = idPub => b64u(sha(Buffer.concat([utf8('dibs-fp-v1\0'), idPub])));
export const pairId = secret => hkdf(secret, Buffer.alloc(0), 'dibs-relay-v1 pair id', 16);
export const pairKey = secret => hkdf(secret, Buffer.alloc(0), 'dibs-relay-v1 pair key', 32);
// The device's name travels encrypted, and so does its relay token: the relay has no
// business knowing it's "Safari on iPhone", and must only ever see the token's hash from us.
export const nameKey = secret => hkdf(secret, Buffer.alloc(0), 'dibs-relay-v1 pair name', 32);
// What lets a tab into the relay's pairing pool: only someone holding the link can derive it,
// and the relay holds only its hash, so it can't tell an open link from a closed one by asking.
export const pairTicket = secret => hkdf(secret, Buffer.alloc(0), 'dibs-relay-v1 pair ticket', 32);
const NAME_AAD = utf8('dibs-pair-name-v1');
// 12-byte nonce, then AES-GCM of the name padded to NAME_PAD bytes and the 32-byte relay token, then the tag.
const NAME_PAD = 64, TOKEN_LEN = 32;
const BOX_LEN = 12 + NAME_PAD + TOKEN_LEN + 16;
// What the relay checks a tab's token against (relay/src/index.js tokenHash()).
export const tokenHash = rt => b64u(sha(Buffer.concat([utf8('dibs-relay-token-v1\0'), rt])).subarray(0, 16));
// The hashes the relay may hold in the Mac socket's attachment (relay/src/index.js MAX_HASHES).
const MAX_HASHES = 56;
// Sign-in codes the relay's index takes from one machine at once (relay/src/index.js MAX_CODES).
const MAX_CODES = 10;

// The pairing code shown beside the QR code, for typing at app.dibs.cc instead of scanning:
// 12 Crockford base32 characters, 7KQM-2XRP-9DHT. The first 4 (R) name a drop at the relay; the
// other 8 (K, 40 bits) never leave this Mac and the person's eyes. The drop holds the link's
// fragment (mid, secret, fingerprint) sealed with AES-256-GCM under
// PBKDF2-SHA256(K, salt "dibs-code-v1" || R, 600,000 iterations). The page fetches the drop by R,
// derives the key from K and opens it, then pairs exactly as the link does, so the relay never
// learns the secret. Someone who gets the box (the relay itself, or a guesser who hit a live R)
// has 2^40 keys to try at 600,000 PBKDF2 rounds each: 3.3e17 HMAC-SHA256 calls on average. A
// top-end GPU does about 9e9 a second, so finding K inside the link's ten minutes takes some
// 60,000 of them, and the secret inside is worthless after those ten minutes or once the link is
// used. The relay hands out each box at most 3 times (relay/src/codebook.js), limits fetches per
// address, and drops the box when the link is used, revoked or expires.
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_ITERATIONS = 600000;
const CODE_SALT = 'dibs-code-v1';
// What people type: lower case, spaces and dashes are fine, and O, I and L read as 0, 1 and 1.
export const normCode = s => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
export const isCode = s => /^[0-9A-HJKMNP-TV-Z]{12}$/.test(s);
const randomCrockford = n => Array.from({ length: n }, () => CROCKFORD[crypto.randomInt(32)]).join('');
// DIBS_FAKE_CODES: codes to hand out first, comma-separated, so a test can make two Macs pick the
// same drop name. Read once per process.
const fakeCodes = (process.env.DIBS_FAKE_CODES || '').split(',').map(normCode).filter(isCode);
// A new code whose drop name none of this Mac's open links uses.
function freshCode() {
  const mine = new Set(load().pairs.map(p => p.cr));
  for (;;) {
    const c = fakeCodes.shift() || randomCrockford(12);
    if (!mine.has(c.slice(0, 4))) return c;
  }
}
// How long dibs pair --remote waits for the relay to take its code (the connector notices the new
// link within TOKEN_SYNC, then it's one round trip), and how many fresh codes it tries when
// another Mac already holds the drop name. One clash is a 1 in a million event; three in a row
// means something else is wrong.
const CODE_ACK_WAIT = 5000;
const CODE_TRIES = 3;
export const showCode = c => `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}`;
const codeKey = (k, r) => crypto.pbkdf2Sync(utf8(k), utf8(CODE_SALT + r), CODE_ITERATIONS, 32, 'sha256');
// iv (12) || ciphertext || tag (16), base64url, with the salt as associated data.
export function sealCode(frag, r, k) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', codeKey(k, r), iv);
  c.setAAD(utf8(CODE_SALT + r));
  return b64u(Buffer.concat([iv, c.update(utf8(frag)), c.final(), c.getAuthTag()]));
}
function openBox(key, box) {
  if (box.length !== BOX_LEN) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, box.subarray(0, 12));
    d.setAAD(NAME_AAD);
    d.setAuthTag(box.subarray(box.length - 16));
    const p = Buffer.concat([d.update(box.subarray(12, box.length - 16)), d.final()]);
    const names = p.subarray(0, NAME_PAD), n = names.indexOf(0);
    return { name: names.subarray(0, n < 0 ? NAME_PAD : n).toString('utf8'), rt: p.subarray(NAME_PAD) };
  } catch { return null; }
}
// Talking from a phone (dibs pair --remote --allow-talk). Messages to agents and answers to their
// questions reach agents as the person's words, and agents act on them, shell commands included,
// so a phone that can talk is remote control of this Mac. Each such phone registers, sealed in its
// pairing message, a second key that signs only after Face ID (or the device passcode): a P-256 key
// in the Secure Enclave with biometry access control (kind raw), or a WebAuthn credential that
// requires user verification (kind webauthn). Every talk call then carries a fresh signature over
// the device, the call, its body and the time, checked here before api() runs it. docs/relay.md,
// "Talking from a phone", is the protocol.
const TALK_AAD = utf8('dibs-pair-talk-v1');
// The sealed key is a few hundred bytes; a WebAuthn credential id is at most 1023.
const TALK_BOX_MAX = 2048;
const CRED_MAX = 1023;
// How far a signature's time may be from this Mac's clock, either way. Phones set their clocks from
// the network, so two minutes covers drift and a slow relay; a replay inside it is caught by the
// time having to go up from the last one this device used.
export const UV_WINDOW = 120e3;
// { kind, pub, cred? } as kept on the device, or null for anything else.
// A computer that types the code instead of a phone (dibs connect <code>) seals this in the same place.
export const COMPUTER = 'computer';
export function talkKeyOf(j) {
  if (j?.kind === COMPUTER) return { kind: COMPUTER };
  if (!j || (j.kind !== 'raw' && j.kind !== 'webauthn')) return null;
  const pub = unb64u(j.pub, 65);
  if (!pub || pub[0] !== 4 || !p256(pub)) return null;
  if (j.kind === 'raw') return { kind: 'raw', pub: j.pub };
  const cred = unb64u(j.cred);
  return cred && cred.length && cred.length <= CRED_MAX ? { kind: 'webauthn', pub: j.pub, cred: j.cred } : null;
}
function openTalkKey(key, box) {
  if (box.length < 12 + 16) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, box.subarray(0, 12));
    d.setAAD(TALK_AAD);
    d.setAuthTag(box.subarray(box.length - 16));
    return talkKeyOf(JSON.parse(Buffer.concat([d.update(box.subarray(12, box.length - 16)), d.final()]).toString('utf8')));
  } catch { return null; }
}
const UV_MISSING = 'Sending that from this phone needs Face ID each time, and this request came without it. Reload the page (or update the app) and try again.';
const UV_BAD = 'The Face ID signature on that didn\'t check out, so nothing was sent.';
const UV_STALE = 'That was signed more than 2 minutes ago, or this phone\'s clock is off, so nothing was sent. Try again.';
const UV_REPLAY = 'That signature was already used, so nothing was sent again.';
// One talk call from a talk device: { body, proof } (body without the signature) when it checks out, else { error }.
// The time must also beat the last one this device used, checked and recorded under one lock.
export function checkTalk(did, tk, m, clock = now) {
  const body = m.body ?? {}, uv = body && typeof body === 'object' ? body.uv : null;
  if (!uv || typeof uv !== 'object' || !Number.isSafeInteger(uv.t)) return { error: UV_MISSING };
  if (Math.abs(clock() - uv.t) > UV_WINDOW) return { error: UV_STALE };
  const bytes = bodyBytes(body);
  if (!bytes || typeof m.path !== 'string' || !signatureOk(did, tk, m.method, m.path, bytes, uv)) return { error: UV_BAD };
  const fresh = locked(w => {
    const d = w.devices[did];
    if (d?.tk?.pub !== tk.pub || (d.tlast || 0) >= uv.t) return false;
    d.tlast = uv.t;
    return true;
  });
  if (!fresh) return { error: UV_REPLAY };
  const { uv: _, ...rest } = body;
  // proof goes with what the call queues, so the agent it reaches can be shown it was signed (src/signed.mjs).
  return { body: rest, proof: proofOf(did, m.method, m.path, bytes, uv) };
}

const hmac = (k, ...parts) => crypto.createHmac('sha256', k).update(Buffer.concat(parts)).digest();
const sameBytes = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
const ZERO = Buffer.alloc(32);

// The keys: made once, and never replaced by a second process racing the first
// (link fails if one exists, and then that one is read).
export function keys() {
  try { return parseKeys(fs.readFileSync(KEYS, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  fs.mkdirSync(HOME, { recursive: true });
  const pem = () => crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const tmp = `${KEYS}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, identity: pem(), relay: pem(), created: now() }), { mode: 0o600 });
  try { fs.linkSync(tmp, KEYS); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  fs.rmSync(tmp, { force: true });
  return parseKeys(fs.readFileSync(KEYS, 'utf8'));
}
function parseKeys(s) {
  const j = JSON.parse(s);
  const identity = crypto.createPrivateKey(j.identity), relay = crypto.createPrivateKey(j.relay);
  const idPub = rawPub(crypto.createPublicKey(identity)), relayPub = rawPub(crypto.createPublicKey(relay));
  return { identity, relay, idPub, relayPub, mid: machineId(relayPub), fp: fingerprint(idPub) };
}

// relay.json: { devices: {id: {pub, name, created, seen, act}}, pairs: [{pid, key, nk, exp, fails, act}], mcp }
// mcp: the person turned on remote MCP (dibs relay mcp on). Off unless they did.
// act: the device may change things (any call but GET). Absent means look only.
// talk, tk, tlast: the device may also message agents and answer them, signing each call with its
// talking key tk ({ kind, pub, cred? }); tlast is the time of the last signature it used.
// push: the dibs app on that phone asked for notifications ({ tok, key, at }, registerPush).
export function load() {
  try {
    const j = readJSON(FILE);
    const obj = k => (j[k] && typeof j[k] === 'object' && !Array.isArray(j[k]) ? j[k] : {});
    return { devices: obj('devices'), pairs: Array.isArray(j.pairs) ? j.pairs : [], mcp: j.mcp === true, accounts: obj('accounts'), approvals: obj('approvals'), pins: obj('pins'), conn: typeof j.conn === 'string' ? j.conn : null };
  } catch { return { devices: {}, pairs: [], mcp: false, accounts: {}, approvals: {}, pins: {}, conn: null }; }
}

// `dibs pair` and the connector both write relay.json; this keeps one from undoing the other.
function locked(fn) {
  const r = underLock(LOCK, h => {
    const w = load();
    const out = fn(w);
    w.pairs = w.pairs.filter(p => p.exp > now());
    commit(h, FILE, JSON.stringify(w), { mode: 0o600 });
    return out;
  }, { wait: LOCK_WAIT, files: [FILE] });
  if (!r) throw new Error(`${LOCK} is held by a dibs that's still running; try again in a moment`);
  return r.out;
}

// A one-time pairing link. The secret is shown once and only its derived pieces are kept.
// act: the device it pairs may change things, not only look. account: it pairs a dibs account
// (the page at /account opens it), which may then give this Mac its account key (join, below).
// talk: it may also message agents and answer them, with Face ID each time (it implies act). The
// link ends in .t so the phone knows to make its talking key before it pairs.
// person: whose phone it is (dibs people), given the device as it pairs.
// links: for another computer to link with this one (src/link.mjs), and nothing else: no phone or browser
// can use it, and no computer can use any other. It's typed on the other computer, where a program could
// use it first, and as a phone it would speak as the person.
// group: made together with another one (the QR code and the typed code of one dibs connect): using either ends both.
// noAct: a phone that may talk and not act. Talking brings acting with it otherwise, and acting asks
// for no Face ID, which nobody who picked --allow-talk was told (the owner, 2026-12-25).
export function newPairing({ act = false, account = false, talk = false, noAct = false, person = null, links = false, group = null } = {}) {
  const k = keys();
  const secret = crypto.randomBytes(32);
  if (talk) act = !noAct;
  const frag = `${k.mid}.${b64u(secret)}.${k.fp}${talk ? '.t' : ''}`;
  // A browser link gets a code to type as well. The account link opens on /account, which has
  // its own sign-in, so it has none.
  const code = account || (group && !links) ? null : freshCode();
  const box = code && sealCode(frag, code.slice(0, 4), code.slice(4));
  const pid = b64u(pairId(secret));
  locked(w => {
    w.pairs.push({ pid, key: b64u(pairKey(secret)), nk: b64u(nameKey(secret)), th: tokenHash(pairTicket(secret)), exp: now() + PAIR_LIFE, fails: 0, ...(act ? { act: true } : {}), ...(talk ? { talk: true } : {}), ...(account ? { acct: true } : {}), ...(code ? { cr: code.slice(0, 4), cb: box } : {}), ...(person ? { person } : {}), ...(links ? { links: true } : {}), ...(group ? { group } : {}) });
    w.pairs = w.pairs.slice(-MAX_PAIRS);
  });
  return { link: account ? `${PAGE}account#join=${frag}` : `${PAGE}#p=${frag}`, ...(code ? { code: showCode(code) } : {}), pid, frag, mid: k.mid, fp: k.fp, life: PAIR_LIFE, exp: now() + PAIR_LIFE, act, talk };
}

// A new code for an open link whose drop name another Mac holds at the relay: the same link,
// sealed again under a fresh drop name and key. Null if the link is gone (used, revoked, expired).
export function recode(pid, frag) {
  const code = freshCode();
  const box = sealCode(frag, code.slice(0, 4), code.slice(4));
  return locked(w => {
    const p = w.pairs.find(x => x.pid === pid);
    if (!p) return null;
    Object.assign(p, { cr: code.slice(0, 4), cb: box });
    delete p.ca;
    return showCode(code);
  });
}

// The relay's answer to a drops message: which drop names it holds for this Mac (ok) and which
// another machine already holds (taken). Kept on each open link as ca, for pairRemote to wait on.
export function dropsAck(m) {
  const ok = new Set(Array.isArray(m?.ok) ? m.ok : []), taken = new Set(Array.isArray(m?.taken) ? m.taken : []);
  locked(w => {
    for (const p of w.pairs) {
      if (typeof p.cr !== 'string') continue;
      if (taken.has(p.cr)) p.ca = 'taken';
      else if (ok.has(p.cr)) p.ca = 'ok';
    }
  });
}

// What the relay said about this link's code: 'ok', 'taken', 'gone' (the link was used or
// revoked meanwhile, so the code no longer matters), or null if it hasn't said within CODE_ACK_WAIT.
async function codeAck(pid, code) {
  const r = normCode(code).slice(0, 4), until = now() + CODE_ACK_WAIT;
  while (now() < until) {
    const p = load().pairs.find(x => x.pid === pid);
    if (!p) return 'gone';
    if (p.cr === r && p.ca) return p.ca;
    await sleep(100);
  }
  return null;
}

export const devices = () => Object.entries(load().devices).map(([id, d]) => ({ id, ...d }));

// Notifications (src/push.mjs). The dibs app gives its APNs token and a push key it made, over its
// own session, so only that phone can set either on its own device record: never another device's,
// and never from the Mac's own page. { off: true } turns them off.
const APNS_TOKEN = /^[0-9a-f]{64,200}$/;
export function registerPush(did, b, clock = now) {
  const off = b?.off === true;
  const key = unb64u(b?.key, 32);
  if (!off && (typeof b?.token !== 'string' || !APNS_TOKEN.test(b.token) || !key))
    return { status: 400, json: { error: 'a notification sign-up is {token: the APNs token in hex, key: 32 bytes in base64url}, or {off: true}' } };
  const done = locked(w => {
    const d = w.devices[did];
    if (!d) return false;
    if (off) delete d.push;
    else d.push = { tok: b.token, key: b.key, at: clock() };
    return true;
  });
  return done ? { status: 200, json: { ok: true, push: !off } } : { status: 403, json: { error: 'this device is not paired' } };
}
// Paired phones with notifications on, for the notifier.
export const pushPhones = () => Object.entries(load().devices).filter(([, d]) => typeof d.rth === 'string' && typeof d.push?.tok === 'string' && unb64u(d.push.key, 32))
  .map(([did, d]) => ({ did, rth: d.rth, tok: d.push.tok, key: d.push.key }));
// Apple says that token is dead (the app was deleted, or notifications reset): the phone signs up
// again with a new one the next time it opens.
export function forgetPush(rth, tok) {
  locked(w => { for (const d of Object.values(w.devices)) if (d.rth === rth && d.push?.tok === tok) delete d.push; });
}

// Removes every device whose id starts with `which` (or all). Live sessions end on their next frame.
export function revoke(which) {
  return locked(w => {
    let n = 0;
    for (const id of Object.keys(w.devices)) if (which === 'all' || id.startsWith(which)) { delete w.devices[id]; n++; }
    if (which === 'all') w.pairs = [];
    return n;
  });
}

// Which computer dialed in, proved with the key its machine id is a hash of: so linking the same two again
// ends the link they had, and no computer can pass for another and end that one's.
export const linkProof = (k, mid, did) => ({ pub: b64u(k.relayPub), sig: b64u(crypto.sign(null, tx('dibs-link-v1', mid, did), k.relay)) });
export function provenComputer(k, did, b) {
  const pub = unb64u(b?.pub, 32), sig = unb64u(b?.sig, 64);
  try { return pub && sig && crypto.verify(null, tx('dibs-link-v1', k.mid, did), okp('Ed25519', pub), sig) ? machineId(pub) : null; } catch { return null; }
}
// What a linked computer is called here, and which one it is (provenComputer).
function nameComputer(did, name, cid) {
  const same = ([x, d]) => (x === did ? d.name === name && d.cid === cid : !cid || d.cid !== cid);
  if (Object.entries(load().devices).every(same)) return [];
  return locked(w => {
    if (!w.devices[did]?.computer) return [];
    const before = [];
    Object.assign(w.devices[did], { name: cleanName(name), ...(cid && { cid }) });
    for (const [x, d] of Object.entries(w.devices)) if (x !== did && cid && d.computer && d.cid === cid) { delete w.devices[x]; before.push(x); }
    return before;
  });
}

// Takes acting away from paired devices and leaves the rest (looking, and talking with Face ID).
// Only ever less: nothing here gives it back, which takes pairing again. A session already open
// feels it at its next request, since each one reads the device's record.
export function dropActions(which) {
  return locked(w => {
    const hit = Object.entries(w.devices).filter(([id]) => which.length >= 4 && id.startsWith(which));
    if (hit.length !== 1) return { n: hit.length };
    const [id, d] = hit[0], had = d.act === true;
    delete d.act;
    return { n: 1, id: id.slice(0, 8), name: d.name, had, level: level(d) };
  });
}

// No control or format characters: a name with a bidi override could pass for another
// device's in dibs pair --list, and a line break for another line in the history.
const cleanName = s => (typeof s === 'string' ? s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : '') || 'a browser';

// Padding: a 4-byte length, the JSON, zeros up to the next bucket.
export function pad(obj, max = BUCKETS.at(-1)) {
  const j = utf8(JSON.stringify(obj));
  const size = BUCKETS.find(b => b >= j.length + 4);
  if (!size || size > max) return null;
  const out = Buffer.alloc(size);
  out.writeUInt32BE(j.length);
  j.copy(out, 4);
  return out;
}
export function unpad(b) {
  if (b.length < 4 || !BUCKETS.includes(b.length)) return null;
  const n = b.readUInt32BE(0);
  if (n > b.length - 4) return null;
  try { return JSON.parse(b.subarray(4, 4 + n).toString('utf8')); } catch { return null; }
}

const nonce = seq => { const n = Buffer.alloc(12); n.writeBigUInt64BE(BigInt(seq), 4); return n; };
const frameAad = (sid, dir, head) => Buffer.concat([utf8('dibs-frame-v1'), sid, Buffer.from([dir]), head]);
export function seal(key, sid, dir, seq, plain) {
  const head = Buffer.alloc(9);
  head[0] = T_FRAME;
  head.writeBigUInt64BE(BigInt(seq), 1);
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce(seq));
  c.setAAD(frameAad(sid, dir, head));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([head, body, c.getAuthTag()]);
}
// The plaintext, or null for anything that isn't exactly frame `seq` under this key.
export function open(key, sid, dir, seq, buf) {
  if (buf.length < 9 + 16 || buf[0] !== T_FRAME) return null;
  const head = buf.subarray(0, 9);
  if (head.readBigUInt64BE(1) !== BigInt(seq)) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(seq));
    d.setAAD(frameAad(sid, dir, head));
    d.setAuthTag(buf.subarray(buf.length - 16));
    return Buffer.concat([d.update(buf.subarray(9, buf.length - 16)), d.final()]);
  } catch { return null; }
}
const hs = obj => Buffer.concat([Buffer.from([T_HS]), utf8(JSON.stringify(obj))]);

// Joining an account: its id, the secret this Mac shows the relay to see the account's
// waiting browsers (the relay keeps only its hash), and the account key itself. Kept in
// relay.json (0600), never sent anywhere but sealed to a browser the person approves.
const B64_32 = /^[A-Za-z0-9_-]{43}$/, B64_16 = /^[A-Za-z0-9_-]{22}$/;
// The address the browser signed in with, so dibs connect --accounts can say which account this
// Mac is on. It comes sealed from the browser; the relay only has its hash.
const EMAIL = /^[^\s@\p{Cc}\p{Cf}]{1,64}@[^\s@\p{Cc}\p{Cf}]{1,190}$/u;
const macName = () => os.hostname().replace(/\.(local|lan|home)$/i, '').slice(0, NAME_MAX);

function joinAccount(dev, did, b) {
  if (!dev.acct) return { status: 403, json: { error: 'Only a dibs account paired with dibs connect --account can join this Mac to it.' } };
  if (!b || !B64_16.test(b.aid) || !B64_32.test(b.secret) || !B64_32.test(b.ak)) return { status: 400, json: { error: 'bad account' } };
  locked(w => { w.accounts = { ...w.accounts, [b.aid]: { secret: b.secret, ak: b.ak, device: did, joined: now(), label: cleanName(b.label), ...(EMAIL.test(b.email) && { email: b.email }) } }; });
  logChange('account join', { account: b.aid.slice(0, 8) });
  return { status: 200, json: { ok: true, name: macName() } };
}

// Handing the account key to a new browser of that account, in the four steps the relay's
// mailbox carries (relay/src/accountbook.js): the browser's commitment, this Mac's ephemeral
// key, the browser's reveal, then the 6-digit code both show. Only when the person types that
// code here (dibs connect --approve <code>) does the key go, sealed to the shared secret, and
// the browser opens it only once the person types the second code this Mac then prints.
//
// Everything in the relay's list is the relay's word, so this Mac pins what it saw first: the
// commitment, the label and its own deadline, with its key, in round 1. A later list that
// changes the commitment is refused, and no request gets a second key: otherwise a relay could
// see this Mac's key, then grind one of its own until the code matched the person's. The keys
// live in this connection's memory, but which ids were pinned is kept in relay.json until their
// deadline, so dropping this Mac's socket doesn't start a request over: a relay that did could
// replay an approved id with keys of its own. An approval also records the keys its codes came
// from, and the account key is sealed only to those.
export const commitOf = (B, n) => b64u(sha(Buffer.concat([utf8('dibs-approve-commit-v1\0'), B, n])));
const sixDigits = b => String(b.readUInt32BE(0) % 1e6).padStart(6, '0');
export function approvalKeys(ss, aid, id, B, M) {
  const salt = sha(tx('dibs-approve-v1', aid, id, B, M));
  const key = hkdf(ss, salt, 'dibs-approve-v1 key', 32);
  return { key, sas: sixDigits(hkdf(ss, salt, 'dibs-approve-v1 sas', 4)), confirm: sixDigits(hkdf(ss, salt, 'dibs-approve-v1 confirm', 4)) };
}
// Browsers of one account that may wait on this Mac at once (the relay keeps at most as many),
// and how long one may: this Mac's clock, never the relay's expires.
export const MAX_WAITING = 5;
const APPROVAL_LIFE = 10 * MIN;
const APPROVAL_ID = /^[A-Za-z0-9_-]{12}$/;
export function sealFor(key, aid, id, ak) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(utf8(`dibs-approve-v1 ${aid}.${id}`));
  return b64u(Buffer.concat([iv, c.update(ak), c.final(), c.getAuthTag()]));
}
// One round for one account, given the mailbox's pending list: what to send back.
// eph: this connection's pins, by request id. A pin outlives its answer until its deadline,
// so a request can't start over with a new key from this Mac.
export function approvalStep(aid, list, eph, t = now()) {
  const out = [];
  const acct = load().accounts[aid];
  if (!acct) return out;
  for (const [id, pin] of eph) if (pin.exp <= t) eph.delete(id);
  const done = (p, pin, step) => { pin.done = true; out.push({ id: p.id, step }); };
  // Round 1 for a new id, recorded in relay.json first: once per id, and at most MAX_WAITING per
  // account until their deadlines, whatever happens to this connection.
  const pinNew = p => locked(w => {
    for (const [id, x] of Object.entries(w.pins)) if (x.exp <= t) delete w.pins[id];
    if (w.pins[p.id] || w.approvals[p.id]) return false;
    if (Object.values(w.pins).filter(x => x.aid === aid).length >= MAX_WAITING) return false;
    w.pins = { ...w.pins, [p.id]: { aid, exp: t + APPROVAL_LIFE, ...(eph.conn && { conn: eph.conn }) } };
    return true;
  });
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || typeof p.id !== 'string' || !APPROVAL_ID.test(p.id)) continue;
    const pin = eph.get(p.id);
    if (!pin) {
      // Refused on an earlier connection (dibs connect --approve found it stale): tell the browser.
      const old = load().approvals[p.id];
      if (old?.refused && old.aid === aid) {
        out.push({ id: p.id, step: { refuse: true } });
        locked(w => { delete w.approvals[p.id]; });
        continue;
      }
      // Round 1, once per request: a fresh one (no key on it yet), while there's room.
      if (p.mac || typeof p.commit !== 'string' || !B64_32.test(p.commit)) continue;
      if (!pinNew(p)) continue;
      const e = crypto.generateKeyPairSync('x25519');
      eph.set(p.id, { aid, e, commit: p.commit, label: cleanName(p.label), exp: t + APPROVAL_LIFE });
      out.push({ id: p.id, step: { mac: b64u(rawPub(e.publicKey)) } });
      continue;
    }
    if (pin.done || pin.aid !== aid || !p.pub || !p.nonce) continue;
    const B = unb64u(p.pub, 32), n = unb64u(p.nonce, 32), M = rawPub(pin.e.publicKey);
    if (!B || !n || p.mac !== b64u(M) || p.commit !== pin.commit || commitOf(B, n) !== pin.commit) { done(p, pin, { refuse: true }); continue; }
    let ss;
    try { ss = crypto.diffieHellman({ privateKey: pin.e.privateKey, publicKey: okp('X25519', B) }); } catch { done(p, pin, { refuse: true }); continue; }
    if (sameBytes(ss, ZERO)) { done(p, pin, { refuse: true }); continue; }
    const { key, sas, confirm } = approvalKeys(ss, aid, p.id, B, M);
    const keys = b64u(sha(tx('dibs-approve-keys-v1', aid, p.id, B, M)));
    const ap = load().approvals[p.id];
    if (ap && (ap.aid !== aid || ap.keys !== keys)) {
      done(p, pin, { refuse: true });
      locked(w => { delete w.approvals[p.id]; });
    } else if (ap?.approved) {
      done(p, pin, { sealed: sealFor(key, aid, p.id, unb64u(acct.ak, 32)) });
      locked(w => { delete w.approvals[p.id]; });
    } else if (ap?.refused) {
      done(p, pin, { refuse: true });
      locked(w => { delete w.approvals[p.id]; });
    } else if (!ap) {
      locked(w => {
        for (const [id, a] of Object.entries(w.approvals)) if (a.exp <= t) delete w.approvals[id];
        w.approvals = { ...w.approvals, [p.id]: { aid, label: pin.label, sas, confirm, keys, exp: pin.exp, ...(eph.conn && { conn: eph.conn }) } };
      });
    }
  }
  return out;
}
// dibs connect --approve <code>: the code the new browser shows. Returns what was approved, with
// the code to type back into that browser; { ambiguous } when more than one browser shows it,
// which only a go-between guessing codes makes likely: those are all refused.
export function approve(code, t = now()) {
  return locked(w => {
    for (const [id, a] of Object.entries(w.approvals)) if (a.exp <= t) delete w.approvals[id];
    const hits = Object.entries(w.approvals).filter(([, a]) => a.sas === code && !a.approved && !a.refused);
    if (!hits.length) return null;
    if (hits.length > 1) { for (const [, a] of hits) a.refused = true; return { ambiguous: hits.length }; }
    // Pinned on a connection that's gone: the key that would seal is gone with it, so this one
    // can never be sent. Refused, so the browser hears so, and the person asks again.
    const [id, a] = hits[0];
    if (a.conn && a.conn !== w.conn) { a.refused = true; return { id, ...a, stale: true }; }
    a.approved = true;
    return { id, ...a };
  });
}
// dibs connect --refuse <id>: no to one waiting browser. The browser hears it on the next round.
export function refuseApproval(id, t = now()) {
  return locked(w => {
    const a = w.approvals[id];
    if (!a || a.exp <= t || a.approved || a.refused) return null;
    a.refused = true;
    return { id, ...a };
  });
}
export const waitingApprovals = (t = now()) => Object.entries(load().approvals).filter(([, a]) => a.exp > t && !a.approved && !a.refused).map(([id, a]) => ({ id, ...a }));
export function removeAccount(which) {
  return locked(w => {
    let n = 0;
    for (const [aid, a] of Object.entries(w.accounts)) if (which === 'all' || aid.startsWith(which)) {
      delete w.accounts[aid];
      if (a.device) delete w.devices[a.device];
      n++;
    }
    return n;
  });
}

// The Mac's half of the protocol, for every channel (one per browser tab) the relay
// opens. No sockets in here: `send(ch, bytes)` and `kick(ch, why)` go to the relay,
// and `call({method, path, body, session})` is src/web.mjs's api().
// admit(ch, hash): tell the relay a pairing tab is now a paired one (after its token's hash is registered).
// links: the linked computers' side of it (src/link.mjs hosting()), for the sessions that are computers.
export function macPeer({ k = keys(), send, kick, call, admit = () => {}, clock = now, links = null }) {
  const chans = new Map();
  const forgetChan = ch => { const c = chans.get(ch); clearTimeout(c?.timer); chans.delete(ch); c?.left?.(); };
  const drop = (ch, why) => { forgetChan(ch); kick(ch, why); };
  // Errors before a session exists are unauthenticated hints for the page, nothing more.
  const refuse = (ch, code) => { send(ch, hs({ t: 'err', code })); drop(ch, code); };

  function opened(ch) {
    if (chans.size >= MAX_CHANNELS) {
      const oldest = [...chans.keys()][0];
      drop(oldest, 'too many tabs');
    }
    const timer = setTimeout(() => chans.get(ch)?.stage !== 'ready' && drop(ch, 'handshake took too long'), HANDSHAKE_TIME);
    timer.unref?.();
    chans.set(ch, { stage: 'new', at: clock(), timer });
  }

  function pair1(ch, m) {
    const pid = unb64u(m.pid, 16), d = unb64u(m.d, 32), nb = unb64u(m.nb, 32), sig = unb64u(m.sig, 64), mac = unb64u(m.mac, 32), box = unb64u(m.name, BOX_LEN);
    // tk: a phone's talking key, sealed. When it's there the transcript covers it too.
    const tkBox = m.tk == null ? null : unb64u(m.tk);
    if (!pid || !d || !nb || !sig || !mac || !box || (m.tk != null && (!tkBox || tkBox.length > TALK_BOX_MAX))) return refuse(ch, 'bad-pair');
    const t1 = tkBox ? tx('dibs-pair1-v1', k.mid, pid, d, nb, box, tkBox) : tx('dibs-pair1-v1', k.mid, pid, d, nb, box);
    let name, rth;
    // Look up, check and spend under one lock, so a link can't pair twice.
    const r = locked(w => {
      const p = w.pairs.find(x => x.pid === b64u(pid) && x.exp > clock());
      if (!p) return { err: 'pair-expired' };
      if (!sameBytes(hmac(unb64u(p.key, 32), t1, sig), mac)) {
        if (++p.fails >= PAIR_FAILS) w.pairs = w.pairs.filter(x => x !== p);
        return { err: 'bad-pair' };
      }
      let devKey;
      try { devKey = okp('Ed25519', d); } catch { return { err: 'bad-pair' }; }
      if (!crypto.verify(null, t1, devKey, sig)) return { err: 'bad-pair' };
      const opened = openBox(unb64u(p.nk, 32), box);
      if (!opened) return { err: 'bad-pair' };
      // Only a link made with --allow-talk lets its key talk; a key sent with any other is ignored.
      // A talk link paired without a key pairs a device that can act but not talk.
      const sealed = tkBox ? openTalkKey(unb64u(p.nk, 32), tkBox) : null;
      const computer = sealed?.kind === COMPUTER, tk = p.talk === true && !computer ? sealed : null;
      if (computer !== (p.links === true) || (p.talk === true && tkBox && !tk)) return { err: 'bad-pair' };
      name = cleanName(opened.name);
      rth = tokenHash(opened.rt);
      w.pairs = w.pairs.filter(x => x !== p && !(p.group && x.group === p.group));
      const did = b64u(crypto.randomBytes(16));
      w.devices[did] = { pub: b64u(d), name, rth, created: clock(), ...(computer ? { computer: true } : p.act === true ? { act: true } : {}), ...(tk ? { talk: true, tk } : {}), ...(p.acct === true ? { acct: true } : {}) };
      return { did, computer, key: unb64u(p.key, 32), person: typeof p.person === 'string' ? p.person : null };
    });
    if (r.err) return refuse(ch, r.err);
    if (r.person && !r.computer) { try { giveDevice(r.person, r.did); } catch (e) { log(`relay: couldn't give ${r.did.slice(0, 8)} to ${r.person}: ${e.message}`); } }
    const nm = crypto.randomBytes(32);
    const t2 = tx('dibs-pair2-v1', k.mid, pid, d, nb, box, k.idPub, nm, utf8(r.did));
    const s2 = crypto.sign(null, t2, k.identity);
    send(ch, hs({ t: 'pair2', m: b64u(k.idPub), nm: b64u(nm), did: r.did, sig: b64u(s2), mac: b64u(hmac(r.key, t2, s2)) }));
    // The relay lets this tab stay once it knows the new token's hash.
    admit(ch, rth);
    log(`relay: paired ${name} (${r.did.slice(0, 8)})`);
  }

  function hello1(ch, c, m) {
    const eb = unb64u(m.eb, 32), nb = unb64u(m.nb, 32);
    const ds = load().devices;
    const dev = typeof m.did === 'string' && Object.hasOwn(ds, m.did) ? ds[m.did] : null;
    if (!eb || !nb) return refuse(ch, 'bad-hello');
    if (!dev) return refuse(ch, 'unpaired');
    const D = unb64u(dev.pub, 32);
    const eph = crypto.generateKeyPairSync('x25519');
    const em = rawPub(eph.publicKey), nm = crypto.randomBytes(32);
    let ss;
    try { ss = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: okp('X25519', eb) }); } catch { return refuse(ch, 'bad-hello'); }
    // A low-order point gives all zeros: an attacker's attempt to fix the secret.
    if (sameBytes(ss, ZERO)) return refuse(ch, 'bad-hello');
    const th = tx('dibs-hs-v1', k.mid, utf8(m.did), D, eb, nb, k.idPub, em, nm);
    const sigM = crypto.sign(null, tx('dibs-hs2-v1', th), k.identity);
    Object.assign(c, { stage: 'hello', did: m.did, D, ss, th, sigM });
    send(ch, hs({ t: 'hello2', em: b64u(em), nm: b64u(nm), sig: b64u(sigM) }));
  }

  function hello3(ch, c, m) {
    const sigD = unb64u(m.sig, 64);
    if (!sigD || !crypto.verify(null, tx('dibs-hs3-v1', c.th, c.sigM), okp('Ed25519', c.D), sigD)) return drop(ch, 'device signature failed');
    // Revoked between hello1 and now: no session.
    if (load().devices[c.did]?.pub !== b64u(c.D)) return drop(ch, 'unpaired');
    const salt = sha(tx('dibs-hs-keys-v1', c.th, c.sigM, sigD));
    Object.assign(c, {
      stage: 'ready', kIn: hkdf(c.ss, salt, 'dibs-relay-v1 key b2m', 32), kOut: hkdf(c.ss, salt, 'dibs-relay-v1 key m2b', 32),
      sid: hkdf(c.ss, salt, 'dibs-relay-v1 sid', 32), seqIn: 0, seqOut: 0, began: clock(), ss: null, th: null,
    });
    try { locked(w => { if (w.devices[c.did]) w.devices[c.did].seen = clock(); }); } catch {}
    // Key confirmation. The page may already have sent its first call behind hello3 (it reads this
    // before any answer); that frame is handled after this function, so the keys are in place.
    out(ch, c, { t: 'ready' });
    const dev = load().devices[c.did];
    if (dev?.computer) c.left = links?.joined(c.did, dev.name, msg => { if (chans.get(ch) === c) out(ch, c, msg); }, () => { if (chans.get(ch) === c) drop(ch, 'it stopped answering'); });
  }

  function out(ch, c, obj) {
    const p = pad(obj) || pad({ t: 'res', id: obj.id, status: 500, json: { error: 'the answer was too big to send through the relay' } });
    send(ch, seal(c.kOut, c.sid, DIR_M2B, c.seqOut++, p));
  }

  async function frame(ch, c, buf) {
    if (buf.length > 9 + MAX_REQUEST + 16) return drop(ch, 'request frame too big');
    const p = open(c.kIn, c.sid, DIR_B2M, c.seqIn, buf);
    if (!p || p.length > MAX_REQUEST) return drop(ch, 'a frame failed to decrypt, or came out of order');
    c.seqIn++;
    const m = unpad(p);
    if (!m || m.t !== 'req' || !Number.isSafeInteger(m.id)) return drop(ch, 'malformed request');
    if (clock() - c.began > SESSION_LIFE) return drop(ch, 'session too old; reconnecting makes new keys');
    const dev = load().devices[c.did];
    if (!dev || dev.pub !== b64u(c.D)) return drop(ch, 'unpaired');
    let res;
    // The route as api() will see it (src/web.mjs parses it the same way), so /api/x/../hook is /api/hook here too.
    let route = null;
    try { if (typeof m.path === 'string' && m.path.startsWith('/api/') && m.path.length <= 512) route = new URL(m.path, 'http://dibs').pathname; } catch {}
    const talks = dev.talk === true && !!dev.tk;
    // A talk call from a phone that may talk runs only with a fresh signature from its talking key.
    const signed = route && talks && talkRoute(m.method, route) ? checkTalk(c.did, dev.tk, m, clock) : null;
    const refused = route && remoteAccess(m.method, route, dev.act === true, !!signed?.body);
    // An account paired through dibs connect --account gives this Mac its account key, so it can
    // hand that key on to the account's new browsers (approve, below). Only such a device may.
    // A linked computer has the one route, and nothing else here has it: it can't reach api() at all.
    if (dev.computer === true || route === '/api/peer') res = dev.computer === true && links && route === '/api/peer' && m.method === 'POST' ? { status: 200, json: await links.asked(c.did, dev.name, m.body) } : { status: 403, json: { error: 'a linked computer can only pass messages between agents' } };
    else if (route === '/api/account/join' && m.method === 'POST') res = joinAccount(dev, c.did, m.body);
    else if (!METHODS.includes(m.method) || !route?.startsWith('/api/')) res = { status: 400, json: { error: 'not an API call' } };
    else if (signed?.error) res = { status: 403, json: { error: signed.error, uv: true } };
    else if (refused) res = { status: 403, json: { error: refused === 'look' ? lookOnlyText(c.did) : refused === 'talk' ? talkText(c.did) : LOCAL_ONLY_TEXT } };
    // Only for the device this session belongs to, whatever the body says.
    else if (route === '/api/push') res = registerPush(c.did, m.body, clock);
    else {
      let timer;
      try {
        res = await Promise.race([
          call({ method: m.method, path: m.path, body: signed ? signed.body : m.body ?? null, session: { kind: 'remote', device: c.did, name: dev.name, act: dev.act === true, talk: talks, ...(signed && { uv: true, proof: signed.proof }) } }),
          new Promise(r => { timer = setTimeout(() => r({ status: 504, json: { error: 'dibs took too long to answer' } }), CALL_TIME); }),
        ]);
      } catch (e) { res = { status: e.status || 500, json: { error: e.status ? e.message : 'dibs hit a bug answering that' } }; }
      clearTimeout(timer);
    }
    // The channel may have closed while api() worked.
    if (chans.get(ch) === c) out(ch, c, { t: 'res', id: m.id, status: res.status, json: res.json ?? null });
  }

  function data(ch, buf) {
    const c = chans.get(ch);
    if (!c) return;
    if (buf[0] === T_FRAME) return c.stage === 'ready' ? frame(ch, c, buf) : drop(ch, 'frame before handshake');
    if (buf[0] !== T_HS || buf.length > 8192) return drop(ch, 'malformed');
    let m;
    try { m = JSON.parse(buf.subarray(1).toString('utf8')); } catch { return drop(ch, 'malformed'); }
    if (c.stage === 'new' && m?.t === 'pair1') { c.stage = 'paired'; return pair1(ch, m); }
    if ((c.stage === 'new' || c.stage === 'paired') && m?.t === 'hello1') return hello1(ch, c, m);
    if (c.stage === 'hello' && m?.t === 'hello3') return hello3(ch, c, m);
    drop(ch, 'unexpected handshake message');
  }

  return {
    open: opened,
    data,
    gone: forgetChan,
    // After a revoke: sessions of devices no longer paired end now, not on their next call.
    sweep() { const d = load().devices; for (const [ch, c] of chans) if (c.did && d[c.did]?.pub !== b64u(c.D)) drop(ch, 'unpaired'); },
    closeAll() { for (const ch of [...chans.keys()]) drop(ch, 'Mac going offline'); },
    get size() { return chans.size; },
  };
}

// What the relay needs to know whom to let in: the hashes of paired browsers' relay tokens
// (the newest MAX_HASHES), the hashes of open links' pairing tickets, and, while remote MCP
// is on, the index hashes of live sign-in codes, so https://mcp.dibs.cc can route a code here.
export function relayTokens(w = load(), t = now()) {
  const h = Object.values(w.devices).filter(d => typeof d.rth === 'string').sort((a, b) => (b.seen || b.created) - (a.seen || a.created)).slice(0, MAX_HASHES).map(d => d.rth);
  return { t: 'tokens', h, p: w.pairs.filter(p => p.exp > t && typeof p.th === 'string').map(p => p.th), c: w.mcp ? mcpCodes().slice(-MAX_CODES) : [] };
}

// The sealed boxes of open links' codes, by drop name, for the relay to hand to whoever types
// the code (see CROCKFORD above). Sent apart from the tokens, which have a size limit of their own.
export function relayDrops(w = load(), t = now()) {
  return { t: 'drops', d: w.pairs.filter(p => p.exp > t && typeof p.cr === 'string' && typeof p.cb === 'string' && p.ca !== 'taken').map(p => ({ r: p.cr, b: p.cb, exp: p.exp })) };
}

function status(state, extra = {}) {
  try {
    const tmp = `${STATUS}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ state, since: now(), pid: process.pid, ...extra }));
    fs.renameSync(tmp, STATUS);
  } catch {}
}

// One line for `dibs service status relay`.
export function statusLine() {
  try {
    const s = JSON.parse(fs.readFileSync(STATUS, 'utf8'));
    if (!makeAlive([s.pid])(s.pid)) return 'not running';
    return `${s.state} ${dur(now() - s.since)}${s.state === 'connected' ? ` to ${s.url}` : s.error ? ` (${s.error})` : ''}, ${devices().length} device${devices().length === 1 ? '' : 's'} paired, ${mcpLine()}`;
  } catch { return null; }
}
// The one to give an MCP client. https://mcp.dibs.cc/<machine id>/mcp works too.
const mcpUrl = () => `${MCP_ORIGIN}/mcp`;
const mcpLine = () => (load().mcp ? `remote MCP on at ${mcpUrl()}` : 'remote MCP off (dibs relay mcp on)');

// What a forwarded MCP request may carry in, and its answer out. Nothing else crosses.
const MCP_IN = ['content-type', 'authorization', 'origin', 'accept', 'mcp-protocol-version'];
const MCP_OUT = ['Content-Type', 'WWW-Authenticate', 'Allow'];
const MCP_BODY_MAX = 64 * 1024;
// The whole http-res message, after JSON: under the relay's 4 MiB socket limit with room to
// spare, so a big answer is a 502 for that request, never a closed connection for everyone.
const MCP_ANSWER_MAX = 3.5 * 1024 * 1024;
// The message carrying an answer back, or a 502 in its place when it would be too big to send.
export function httpRes(id, r) {
  const msg = JSON.stringify({ t: 'http-res', id, ...r });
  return Buffer.byteLength(msg) > MCP_ANSWER_MAX ? JSON.stringify({ t: 'http-res', id, ...offJson(502) }) : msg;
}
const offJson = status => ({ status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'not here' }) });

// One request the relay forwarded from mcp.dibs.cc: answered by src/web.mjs's own MCP and
// sign-in, only while the person has remote MCP on, read fresh each time so `off` is immediate.
const mcpHandles = {};
export async function mcpAnswer(m, k = keys()) {
  if (!load().mcp) return offJson(404);
  if (!['GET', 'POST'].includes(m.method) || typeof m.path !== 'string' || !m.path.startsWith('/') || m.path.length > 2048) return offJson(400);
  const body = typeof m.body === 'string' ? m.body : '';
  if (Buffer.byteLength(body) > MCP_BODY_MAX) return offJson(413);
  const headers = {};
  for (const h of MCP_IN) if (typeof m.headers?.[h] === 'string' && m.headers[h].length <= 4096) headers[h] = m.headers[h];
  // bare: sent to https://mcp.dibs.cc itself and routed here by code or token tag.
  const bare = m.bare === true;
  mcpHandles[bare] ||= remoteMcp(k.mid, MCP_ORIGIN, bare);
  const ip = typeof m.ip === 'string' ? m.ip.slice(0, 64) : 'unknown';
  const r = await mcpHandles[bare]({ method: m.method, path: m.path, headers, body, ip });
  const out = {};
  for (const h of MCP_OUT) if (r.headers[h] != null) out[h] = String(r.headers[h]);
  return { status: r.status, headers: out, body: r.body };
}

function relayUrl(u) {
  let x;
  try { x = new URL(u); } catch { die(`${u} isn't a URL. dibs relay [--url wss://app.dibs.cc]`); }
  // ws:// only to this machine (the local test relay): elsewhere the relay's own
  // authentication would travel in the clear. The frames are end-to-end encrypted either way.
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(x.hostname);
  if (!(x.protocol === 'wss:' || (x.protocol === 'ws:' && local))) die(`the relay has to be wss:// (ws:// only on this machine), not ${u}`);
  return x;
}

// dibs relay [--url wss://app.dibs.cc]: keeps one outbound connection to the relay
// up, with backoff. Off until the person turns it on (dibs service install relay).
export async function relay(args) {
  // dibs relay mcp on|off: whether MCP clients may reach this Mac through mcp.dibs.cc.
  if (args[0] === 'mcp') {
    if (args[1] !== 'on' && args[1] !== 'off') return console.log(`${mcpLine()}. dibs relay mcp on|off`);
    const on = args[1] === 'on';
    locked(w => { w.mcp = on; });
    logChange('relay mcp', { on });
    if (!on) return console.log('Remote MCP is off: requests through mcp.dibs.cc get 404. Clients signed in through it stay listed in dibs pair --list until you revoke them.');
    return console.log(`Remote MCP is on. Add ${mcpUrl()} as a connector in Claude (or any MCP client) and sign in with a code from dibs pair (12 characters while remote MCP is on).\nThe relay carries this traffic decrypted (TLS ends at Cloudflare), unlike the page. It stays read-only. Turn it off: dibs relay mcp off`);
  }
  let url = RELAY;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--url') url = args[++i] || die('--url needs the relay address');
    else die(`unknown ${args[i]}. dibs relay [--url ${RELAY}]`);
  }
  const base = relayUrl(url);
  await singleInstance(PIDFILE, 'dibs relay is already running');
  const k = keys();
  const { api } = await import('./web.mjs');
  log(`dibs relay: machine ${k.mid}, fingerprint ${k.fp.slice(0, 16)}...; pair a browser with dibs pair --remote`);
  const links = await (await import('./link.mjs')).run({ base: url, hosted: () => devices().filter(d => d.computer), rename: nameComputer, off: did => revoke(did), prove: (mid, did) => linkProof(k, mid, did), proven: (did, b) => provenComputer(k, did, b) });
  renew('relay');
  let wait = BACKOFF_MIN;
  for (;;) {
    const began = now();
    const why = await connectOnce(base, k, api, links);
    // A connection that held a while starts the backoff over.
    if (now() - began > BACKOFF_MAX) wait = BACKOFF_MIN;
    status('reconnecting', { url: base.origin, error: why });
    log(`relay: ${why}; trying again in ${dur(wait)}`);
    await sleep(wait * (0.75 + Math.random() / 2));
    wait = Math.min(wait * 2, BACKOFF_MAX);
  }
}

// One connection, until it drops. Resolves with why.
export function connectOnce(base, k, call, links = null) {
  return new Promise(resolve => {
    const url = new URL(`/ws/m/${k.mid}`, base);
    status('connecting', { url: base.origin });
    let ws;
    try { ws = new WebSocket(url); } catch (e) { return resolve(e.message); }
    ws.binaryType = 'arraybuffer';
    let authed = false, lastHeard = now(), done = false, sentTokens = '', sentDrops = '';
    const finish = why => { if (done) return; done = true; clearInterval(awake); clearInterval(beat); clearInterval(watch); clearInterval(approvals); peer.closeAll(); try { ws.close(); } catch {} resolve(why); };
    // The relay's list of who may connect follows relay.json within a second: a new link opens
    // the pairing pool, a pairing adds a hash, a revoke removes one (and its open sessions end).
    const syncTokens = () => {
      if (!authed || ws.readyState !== 1) return;
      const w = load();
      const t = JSON.stringify(relayTokens(w)), d = JSON.stringify(relayDrops(w));
      if (d !== sentDrops) { sentDrops = d; ws.send(d); }
      if (t === sentTokens) return;
      sentTokens = t;
      ws.send(t);
      peer.sweep();
    };
    // What reaches the person goes to their phones as notifications (src/push.mjs).
    const notifier = pusher({ mid: k.mid, phones: pushPhones, forget: forgetPush, send: text => (authed && ws.readyState === 1 ? (ws.send(text), true) : false) });
    let pushFailed = false;
    const notify = () => {
      try { notifier.tick(); pushFailed = false; } catch (e) { if (!pushFailed) log(`relay: notifications: ${e.message}`); pushFailed = true; }
    };
    const watch = setInterval(() => { syncTokens(); notify(); }, TOKEN_SYNC);
    // Browsers of this Mac's accounts waiting for its key: asked for every few seconds, only
    // while this Mac belongs to an account.
    // eph.conn names this connection in relay.json, so dibs connect --approve can tell when the
    // key a request was pinned with went with an earlier one (a restart, a dropped socket).
    const eph = Object.assign(new Map(), { conn: b64u(crypto.randomBytes(9)) });
    locked(w => { w.conn = eph.conn; });
    const askApprovals = () => {
      if (!authed || ws.readyState !== 1) return;
      for (const [aid, a] of Object.entries(load().accounts)) ws.send(JSON.stringify({ t: 'acct-pending', aid, secret: a.secret, ref: aid }));
    };
    const approvals = setInterval(askApprovals, APPROVAL_POLL);
    const peer = macPeer({
      k, call, links,
      send: (ch, buf) => ws.readyState === 1 && ws.send(Buffer.concat([Buffer.from(ch, 'base64url'), buf])),
      kick: ch => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'kick', ch })),
      admit: (ch, h) => { syncTokens(); if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'admit', ch, h })); },
    });
    // A Mac that slept wakes holding a connection that's gone: seen by the timer running late, and made again at once.
    let ticked = now();
    const awake = setInterval(() => { const t = now(), slept = t - ticked > SLEPT; ticked = t; if (slept) finish('this computer was asleep'); }, 3000);
    const beat = setInterval(() => {
      if (now() - lastHeard > PONG_WAIT) return finish('the relay stopped answering');
      if (ws.readyState === 1) ws.send('{"t":"ping"}');
    }, PING_EVERY);
    ws.onmessage = e => {
      lastHeard = now();
      if (typeof e.data === 'string') {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'challenge' && !authed) {
          const n = unb64u(m.n, 32);
          if (!n) return finish('the relay sent a bad challenge');
          const sig = crypto.sign(null, tx('dibs-relay-auth-v1', k.mid, n, base.host), k.relay);
          return ws.send(JSON.stringify({ t: 'auth', pub: b64u(k.relayPub), sig: b64u(sig) }));
        }
        if (m.t === 'ok') { authed = true; syncTokens(); status('connected', { url: base.origin }); return log(`relay: connected to ${base.origin}`); }
        if (!authed) return;
        if (m.t === 'acct-pending-res' && typeof m.ref === 'string' && Array.isArray(m.pending)) {
          for (const s of approvalStep(m.ref, m.pending, eph)) ws.send(JSON.stringify({ t: 'acct-answer', aid: m.ref, secret: load().accounts[m.ref]?.secret, id: s.id, step: s.step }));
          return;
        }
        if (m.t === 'http' && typeof m.id === 'string') {
          return mcpAnswer(m, k).catch(() => offJson(500)).then(r => { if (ws.readyState === 1) ws.send(httpRes(m.id, r)); });
        }
        if (m.t === 'push-res') { try { notifier.answer(m); } catch (e) { log(`relay: couldn't forget a dead notification token: ${e.message}`); } return; }
        if (m.t === 'drops-res') { try { dropsAck(m); } catch (e) { log(`relay: couldn't note which codes the relay took: ${e.message}`); } return; }
        if (m.t === 'open' && unb64u(m.ch, 16)) return peer.open(m.ch);
        if (m.t === 'gone' && unb64u(m.ch, 16)) return peer.gone(m.ch);
        return;
      }
      if (!authed) return;
      const b = Buffer.from(e.data);
      if (b.length < 17) return;
      peer.data(b64u(b.subarray(0, 16)), b.subarray(16));
    };
    ws.onclose = e => finish(e.code === 4401 ? 'the relay refused this machine\'s signature' : `connection closed (${e.code}${e.reason ? ` ${e.reason}` : ''})`);
    ws.onerror = e => finish(`couldn't reach ${base.origin}: ${e.message || e.error?.message || 'connection failed'}`);
  });
}

const ago = t => (t ? `${dur(now() - t)} ago` : 'never');

// The remote half of `dibs pair`: --remote [--allow-actions], and its rows in --list and --revoke.
// What the device will be able to do, said before its code: --allow-talk used to mention acting in one
// sentence under the QR code, not that it asks for no Face ID (the owner, 2026-12-25).
export function grants({ act, talk }) {
  const out = ['The device you pair with this can:', '  look at your agents, their jobs and messages, and this machine'];
  if (act) out.push('  change jobs and settings, with NO Face ID: stop, pause, resume and reorder jobs, your hours, this machine\'s speed');
  if (talk) out.push('  message your agents and answer their questions as you, with Face ID (or the passcode) every time');
  if (act && talk) out.push('To leave out changing jobs and settings: dibs connect --phone --allow-talk --no-actions');
  if (!act && !talk) out.push('To let it do more: dibs help phone');
  return out.join('\n');
}
// A link and its code. The code comes back only once the relay has taken it, so the one shown works. Another
// Mac holding the same drop name gets a fresh code for the same link; no answer from the relay (it's slow,
// or the connector isn't running) gives the code with ack null. wait: how long a connector just started
// has to get through before it counts as not running.
export async function invite(o, wait = 0) {
  const p = newPairing(o);
  logChange('pair remote', { actions: p.act, ...(o.talk && { talk: true }), ...(o.links && { computer: true }), ...(o.person && { person: o.person }) });
  let s = statusLine();
  for (const t = now(); !s?.startsWith('connected') && now() - t < wait; s = statusLine()) await sleep(100);
  const connected = !!s?.startsWith('connected');
  let code = p.code, ack = connected ? await codeAck(p.pid, code) : null;
  for (let i = 1; ack === 'taken' && i < CODE_TRIES; i++) {
    code = recode(p.pid, p.frag);
    ack = code ? await codeAck(p.pid, code) : 'gone';
  }
  return { p, code, ack, connected, s };
}
export async function pairRemote({ act = false, talk = false, noAct = false, person = null } = {}) {
  console.log(`${grants({ act: talk ? !noAct : act, talk })}\n`);
  const { p, code, ack, connected, s } = await invite({ act, talk, noAct, person });
  const page = PAGE.replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (ack === 'taken') {
    console.log(`${render(qr(p.link))}\n`);
    console.log(`Scan the QR code with your phone. Its code clashed with another Mac's at the relay, so there's none to type this time: run dibs pair --remote again for one.`);
  } else {
    console.log(`${render(qr(p.link))}\nCode: ${code}\n`);
    console.log(`Scan the QR code with your phone, or type the code at ${page}.`);
    if (connected && !ack) console.log(`The relay hasn't confirmed the code yet, so it may not work. The QR code works either way.`);
  }
  console.log(`It works once, until ${clockOf(p.exp)} (${p.life / MIN} minutes). That browser checks it reached this Mac by its fingerprint ${p.fp.slice(0, 16)}...`);
  console.log(`The QR code as a link:\n${p.link}\n`);
  if (act || talk) console.log('If the phone is lost, take it off at once: dibs connect --remove <id> (dibs connect --list shows it).');
  if (person) console.log(`\nIt's ${person}'s phone: it hears about ${person}'s agents and what's everyone's (dibs people).`);
  if (!s || s.startsWith('not running')) console.log('\nThis computer can\'t be reached from outside yet, so the code won\'t work until it can. Turn dibs on: dibs on');
}
// dibs connect --account: a link a browser signed in to a dibs account opens, to add this Mac to
// the account. Every browser of the account then reaches this Mac, and this Mac can hand the
// account's key to its new browsers (dibs connect --approve).
export function pairAccount({ act = false } = {}) {
  const p = newPairing({ act, account: true });
  logChange('connect account', { actions: act });
  console.log(`${render(qr(p.link))}\n${p.link}\n`);
  console.log('Open this link in the browser where you use your dibs account. If you aren\'t signed in there yet, sign in on that page and it carries on.');
  console.log(`One use, until ${clockOf(p.exp)} (${p.life / MIN} minutes). Then every browser you sign in with shows this Mac. Do the same on each Mac you want to see.`);
  console.log(act ? 'Those browsers can act: boost, pause, resume and stop jobs, cap an agent, set the pace, cancel scheduled runs.'
    : 'Those browsers can only look. To let them change things: dibs connect --account --allow-actions');
  console.log('This doesn\'t join your Macs together. To run jobs on another one: dibs connect --machine');
  const s = statusLine();
  if (!s || s.startsWith('not running')) console.log('\nThis computer can\'t be reached from outside yet, so the code won\'t work until it can. Turn dibs on: dibs on');
}
const clockOf = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export const level = d => (d.computer === true ? 'a computer: its agents and yours can message each other' : d.talk === true && d.tk ? (d.act === true ? 'can act (no Face ID) and talk (Face ID each time)' : 'can talk (Face ID each time) but not act') : d.act === true ? 'can act' : 'look only');
export function listRemote() {
  const ds = devices().filter(d => !d.computer);
  if (load().mcp) console.log(`(${mcpLine()})`);
  for (const d of ds) console.log(`${d.id.slice(0, 8)}  ${d.acct ? 'account' : 'remote'}: ${d.name}, ${level(d)}  paired ${new Date(d.created).toLocaleString()}, last connected ${ago(d.seen)}`);
  const accts = Object.entries(load().accounts);
  for (const [aid, a] of accts) console.log(`${aid.slice(0, 8)}  dibs account${a.email ? ` ${a.email}` : a.label && a.label !== 'a browser' ? ` ${a.label}` : ''}: this Mac holds its key and approves its new browsers (dibs connect --approve)  joined ${new Date(a.joined).toLocaleString()}`);
  const wait = waitingApprovals();
  if (wait.length) console.log(`${wait.length} browser${wait.length > 1 ? 's' : ''} waiting for approval: type the 6-digit code it shows, dibs connect --approve <code>`);
  return ds.length + accts.length;
}
