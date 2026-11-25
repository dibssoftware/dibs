// Notifications for the dibs iPhone app, through Apple's push service (APNs). The Mac seals what
// a notification says to each phone under a key only that phone and the Mac hold (src/push.mjs in
// the dibs repo); this Worker only adds the address and Apple's signature. So neither the relay nor
// Apple reads a word of it: Apple sees a fixed "Something needs you" and a sealed box, which the
// phone's notification extension opens and shows in its place.
//
// Which phone a Mac may reach is the phone's word, not the Mac's: a phone that proves it's paired
// (its relay token, as for any tab) tells the relay its APNs token on that machine's socket, and the
// machine's object keeps it under the relay token's hash. A Mac names a phone by that hash and must
// give the same APNs token, so it can only reach phones that are paired to it and asked for
// notifications from it.
//
// Secrets: APNS_KEY (the .p8, PEM), APNS_KEY_ID and APNS_TEAM_ID (relay/README.md). Without them a
// push answers 503 and nothing else changes.

export const TOPIC = 'cc.dibs.phone';
const HOSTS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
// What Apple sees, and what the phone shows if its extension can't open the box.
export const FALLBACK = { title: 'dibs', body: 'Something needs you' };
// APNs tokens are 32 bytes today; Apple says they may grow, up to 100.
export const APNS_TOKEN = /^[0-9a-f]{64,200}$/;
// A sealed box: the padded JSON is at most 2 KiB, plus its nonce and tag, in base64url.
export const BOX_MAX = 3000;
// Phones one push message from the Mac may name: one per paired device at most (index.js MAX_BROWSERS).
export const MAX_ITEMS = 8;
// Apple refuses a provider token older than an hour and asks for a new one no more than every 20
// minutes, so one lasts 45.
const JWT_LIFE = 45 * 60e3;
// A notification still undelivered after a day is about something long settled.
const EXPIRES_IN = 86400;

const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = new TextEncoder();

function pemDer(pem) {
  const body = String(pem).replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  return Uint8Array.from(atob(body), c => c.charCodeAt(0));
}

let cached = null;
// The provider token: ES256 over {alg, kid}.{iss, iat}, signed with the APNs key. WebCrypto's
// ECDSA signature is already r || s, which is what JWS wants.
export async function providerToken(env, t = Date.now()) {
  if (cached && cached.kid === env.APNS_KEY_ID && t - cached.at < JWT_LIFE) return cached.jwt;
  const key = await crypto.subtle.importKey('pkcs8', pemDer(env.APNS_KEY), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ alg: 'ES256', kid: env.APNS_KEY_ID })));
  const claims = b64u(enc.encode(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: Math.floor(t / 1000) })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`));
  cached = { kid: env.APNS_KEY_ID, at: t, jwt: `${head}.${claims}.${b64u(sig)}` };
  return cached.jwt;
}
export const forgetToken = () => { cached = null; };
export const configured = env => !!(env.APNS_KEY && env.APNS_KEY_ID && env.APNS_TEAM_ID);

// What goes to Apple: the fixed words, mutable-content so the extension runs, the sealed box, and
// the machine id, so the phone knows which Mac's key opens it.
export const payload = (box, mid) => JSON.stringify({ aps: { alert: FALLBACK, 'mutable-content': 1, sound: 'default' }, d: box, m: mid });

// One notification to one phone. { status, reason }: 200, or Apple's status and reason
// (410 Unregistered: the app is gone from that phone, so its token is dead).
export async function send(env, { tok, sb }, body, fetcher = fetch, t = Date.now()) {
  const jwt = await providerToken(env, t);
  const r = await fetcher(`${HOSTS[sb ? 'sandbox' : 'production']}/3/device/${tok}`, {
    method: 'POST',
    headers: { authorization: `bearer ${jwt}`, 'apns-topic': TOPIC, 'apns-push-type': 'alert', 'apns-priority': '10',
      'apns-expiration': String(Math.floor(t / 1000) + EXPIRES_IN), 'content-type': 'application/json' },
    body,
  });
  if (r.status === 200) return { status: 200 };
  let reason = null;
  try { reason = (await r.json()).reason || null; } catch {}
  // A refused provider token is made again on the next push.
  if (r.status === 403) forgetToken();
  return { status: r.status, reason: typeof reason === 'string' ? reason.slice(0, 64) : null };
}

// The Mac's push message, checked: up to MAX_ITEMS of { h, tok, d }, or null.
export function items(m) {
  if (!Array.isArray(m?.n) || !m.n.length || m.n.length > MAX_ITEMS) return null;
  const ok = m.n.every(x => typeof x?.h === 'string' && /^[A-Za-z0-9_-]{22}$/.test(x.h) && typeof x.tok === 'string' && APNS_TOKEN.test(x.tok)
    && typeof x.d === 'string' && x.d.length <= BOX_MAX && /^[A-Za-z0-9_-]+$/.test(x.d));
  return ok ? m.n.map(x => ({ h: x.h, tok: x.tok, d: x.d })) : null;
}

// The APNs token a proven tab gives in its hello, or null.
export const helloToken = m => (typeof m?.apns === 'string' && APNS_TOKEN.test(m.apns) ? { tok: m.apns, sb: m.sb === true } : null);

// The machine object's storage holds one entry per phone that asked for notifications from it,
// under its relay token's hash h: { tok, sb }. Nothing else about it, and nothing about a push.
const KEY = h => `apns:${h}`;
export async function bind(storage, h, t) {
  const had = await storage.get(KEY(h));
  if (had?.tok !== t.tok || had?.sb !== t.sb) await storage.put(KEY(h), { tok: t.tok, sb: t.sb });
}
// After the Mac's list of paired devices changes: an unpaired phone's entry goes.
export async function prune(storage, isRegistered) {
  for (const k of (await storage.list({ prefix: 'apns:' })).keys()) if (!isRegistered(k.slice(5))) await storage.delete(k);
}

// Statuses that mean the token is dead: the app is gone from the phone, or the token never was one.
const DEAD = new Set(['Unregistered', 'BadDeviceToken', 'DeviceTokenNotForTopic']);

// One push message from the Mac: each item goes out only to a phone this machine's object holds
// under that hash, registered by this Mac now, with the same APNs token, and within the Mac's budget
// (allow(n): how many of n it may send). Returns one result per item for the Mac: { h, status,
// reason?, gone? }. gone: the token is dead, its entry is dropped, and the Mac should forget it.
export async function deliver({ env, storage, mid, list, isRegistered, allow, fetcher = fetch }) {
  if (!configured(env)) return list.map(x => ({ h: x.h, status: 503, reason: 'notifications are not set up on this relay' }));
  let budget = allow(list.length);
  const out = [];
  for (const x of list) {
    const bound = isRegistered(x.h) ? await storage.get(KEY(x.h)) : null;
    if (!bound || bound.tok !== x.tok) { out.push({ h: x.h, status: 403, reason: 'no phone paired with this Mac asked for notifications with that token' }); continue; }
    if (budget < 1) { out.push({ h: x.h, status: 429, reason: 'too many notifications from this Mac; wait a minute' }); continue; }
    budget--;
    let r;
    try { r = await send(env, bound, payload(x.d, mid), fetcher); } catch { r = { status: 502, reason: 'APNs could not be reached' }; }
    if (r.status === 410 || DEAD.has(r.reason)) {
      await storage.delete(KEY(x.h));
      r.gone = true;
    }
    out.push({ h: x.h, ...r });
  }
  return out;
}
