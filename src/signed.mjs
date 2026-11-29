// The person's signature on what they send from a paired phone. Agents act on "Message from
// the person", and every file dibs keeps in ~/.dibs can be written by any process running as
// this user, so a line in messages.json proves nothing by itself. What does: a phone paired with
// --allow-talk signs each message, answer and vote with a key that never leaves it (a Secure
// Enclave key behind Face ID, or a passkey that requires user verification; docs/relay.md
// "Talking from a phone"). src/relay.mjs checks that signature before the call runs and keeps it
// with what the call queues; src/talk.mjs checks it again here when it hands the message to an
// agent, against the phone's public key kept at pairing. Writing a message into the file gets a
// forger nothing without the phone.
//
// What this can't stop: a process that rewrites dibs's own code, the hook, or the phone's public
// key in relay.json. Those change what dibs believes, not what the phone signed. docs/relay.md
// "What a signature proves" says the rest.
//
// Loaded by the hook only when a message waits (src/talk.mjs), so it reads one file and nothing else.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './config.mjs';

export const PAGE = process.env.DIBS_RELAY_PAGE || 'https://app.dibs.cc/';
const DEVICES = path.join(HOME, 'relay.json');
// Messages are kept a week (src/talk.mjs KEEP_FOR), and a copy of a signed message is caught by
// finding the one already delivered. Past a week that record is gone, so an older signature isn't taken.
export const PROOF_LIFE = 7 * 24 * 36e5;

const b64u = b => Buffer.from(b).toString('base64url');
function unb64u(s, len) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const b = Buffer.from(s, 'base64url');
  return b64u(b) === s && (len == null || b.length === len) ? b : null;
}
const utf8 = s => Buffer.from(String(s), 'utf8');
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const tx = (label, ...fields) => Buffer.concat([label, ...fields].flatMap(f => { const b = Buffer.isBuffer(f) ? f : utf8(f); return [u32(b.length), b]; }));
const sha = b => crypto.createHash('sha256').update(b).digest();
const sameBytes = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

export const p256 = raw => { try { return crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33)) }, format: 'jwk' }); } catch { return null; } };

// The body as signed: its fields sorted, no spaces, each a string or true/false, written as
// JSON.stringify writes them. Null when it has anything else, which no talk call needs.
export function bodyBytes(body) {
  if (body == null) body = {};
  if (typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body).filter(k => k !== 'uv').sort();
  if (keys.some(k => !/^[A-Za-z]{1,32}$/.test(k) || !['string', 'boolean'].includes(typeof body[k]))) return null;
  return utf8(`{${keys.map(k => `${JSON.stringify(k)}:${JSON.stringify(body[k])}`).join(',')}}`);
}
// What the phone's key signs for one call.
export const talkDigest = (did, method, where, body, t) => sha(tx('dibs-talk-v1', did, method, where, sha(body), String(t)));
const verifyP256 = (pub, data, sig, dsaEncoding) => { try { return crypto.verify('sha256', data, { key: p256(unb64u(pub, 65)), dsaEncoding }, sig); } catch { return false; } };
// rpId and origin: the page's (app.dibs.cc), where the browser made the credential.
function webauthnOk(tk, digest, uv, page = new URL(PAGE)) {
  const ad = unb64u(uv.authenticatorData), cd = unb64u(uv.clientDataJSON), sig = unb64u(uv.sig);
  if (!ad || !cd || !sig || ad.length < 37 || sig.length > 80) return false;
  let c;
  try { c = JSON.parse(cd.toString('utf8')); } catch { return false; }
  // User present (bit 0) and user verified (bit 2): Face ID or the passcode, not just a tap.
  const flags = ad[32];
  if (!sameBytes(ad.subarray(0, 32), sha(utf8(page.hostname))) || !(flags & 1) || !(flags & 4)) return false;
  if (c?.type !== 'webauthn.get' || c.challenge !== b64u(digest) || c.origin !== page.origin || c.crossOrigin === true) return false;
  return verifyP256(tk.pub, Buffer.concat([ad, sha(cd)]), sig, 'der');
}
// Whether uv is the talking key tk's signature over this call: device did, method, path, body bytes.
export function signatureOk(did, tk, method, where, bytes, uv) {
  if (!uv || typeof uv !== 'object' || !Number.isSafeInteger(uv.t) || uv.kind !== tk?.kind) return false;
  const digest = talkDigest(did, method, where, bytes, uv.t);
  if (tk.kind === 'raw') { const sig = unb64u(uv.sig, 64); return !!sig && verifyP256(tk.pub, digest, sig, 'ieee-p1363'); }
  return tk.kind === 'webauthn' && webauthnOk(tk, digest, uv);
}

// What a checked call leaves with what it queued: the device, the call and the exact bytes signed.
export const proofOf = (did, method, where, bytes, uv) => ({ d: did, m: method, p: where, b: bytes.toString('utf8'), uv });

// The paired devices, read without relay.json's lock: writes are renames.
export function devices() {
  try { const d = JSON.parse(fs.readFileSync(DEVICES, 'utf8')).devices; return d && typeof d === 'object' ? d : {}; } catch { return {}; }
}

// Every name web/transport.js deviceName() can produce, and the dibs app's (src/web.mjs has the same).
const LABEL = /^(Edge|Firefox|Chrome|Safari|A browser|dibs app)( on (iPhone|iPad|Android|Mac|Windows|Linux))?$/;
const label = (dev, did) => `${LABEL.test(dev?.name || '') ? dev.name : 'a browser'} (remote ${String(did).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8)})`;

// A kept proof checked again: { ok, route, body, device } when a phone still paired with this Mac,
// allowed to talk, signed these bytes in the last week; else { why }, in words for the agent.
export function checkProof(x, t = Date.now(), list = devices()) {
  if (!x || typeof x !== 'object' || typeof x.d !== 'string' || typeof x.m !== 'string' || typeof x.p !== 'string' || typeof x.b !== 'string')
    return { why: 'its signature is malformed' };
  const dev = Object.hasOwn(list, x.d) ? list[x.d] : null;
  if (!dev || dev.talk !== true || !dev.tk) return { why: 'the phone that signed it is no longer paired with this Mac' };
  if (!Number.isSafeInteger(x.uv?.t) || t - x.uv.t > PROOF_LIFE) return { why: 'it was signed more than a week ago' };
  if (!signatureOk(x.d, dev.tk, x.m, x.p, utf8(x.b), x.uv)) return { why: "its signature doesn't check out" };
  let body, route;
  try { body = JSON.parse(x.b); route = new URL(x.p, 'http://dibs').pathname; } catch { return { why: 'its signature is malformed' }; }
  return { ok: true, route, body, device: label(dev, x.d) };
}
