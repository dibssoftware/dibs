// Computers linked to each other, so an agent on one messages an agent on the other as if they were on the
// same one. dibs connect shows a code; dibs connect <code> on the other computer links them, wherever each
// is: no shared network, no account. One connection stays open between them through the relay
// (src/relay.mjs), so a message goes the moment it's written and arrives without anyone asking for it.
//
// The computer that typed the code dials the one that showed it, with the handshake a browser uses
// (web/transport.js), so everything is encrypted end to end and the relay sees sizes and times. After
// that both ends ask and answer alike. A linked computer may do three things here and no others: message
// an agent, as the agent that wrote it and never as this computer's person; ask who's running; and unlink.
// It can't run anything, change anything or read a file.
//
// dibs tell and the rest run for a moment each, so they hand over to the process that holds the
// connections (dibs relay) through LINK_SOCK.
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME } from './config.mjs';
import { underLock, commit } from './lock.mjs';
import { readJSON } from './durable.mjs';
import { now, log, sleep } from './util.mjs';

const LINKS = path.join(HOME, 'links.json');
const OUTBOX = path.join(HOME, 'links-out.json');
const LOCK = path.join(HOME, 'links.lock');
// Windows has no socket files; a named pipe does the same there.
const LINK_SOCK = process.platform === 'win32' ? `\\\\.\\pipe\\dibs-link-${crypto.createHash('sha256').update(HOME).digest('hex').slice(0, 16)}` : path.join(HOME, 'link.sock');
const RELAY = process.env.DIBS_RELAY_URL || 'wss://app.dibs.cc';

// An answer takes one round trip, well under a second. Past this the other computer isn't there.
const ANSWER = 5000;
const CHECK_EVERY = 6e4;
// A laptop that slept comes back holding a connection that looks open and isn't. A timer that ran this
// late says it slept, and the connection is checked at once instead of at the next CHECK_EVERY.
const TICK = 3000, SLEPT = 12e3;
const BACKOFF_MIN = 500, BACKOFF_MAX = 15e3;
// The other side says it doesn't know this computer. It has to say so this many times in a row, since it's
// also what's heard in the moment it restarts, and after that it's asked only this often: the relay carries
// that answer and could have made it up.
const REMOVED_SAYS = 4, REMOVED_WAIT = 10 * 6e4;
const HANDSHAKE = 20e3;
// Messages kept for a computer that's asleep: how many, how long, and how often one it was too busy for is tried again.
const OUT_MAX = 200, OUT_LIFE = 3 * 864e5, OUT_RETRY = 20e3, BUSY_RETRY = 1000;
// A linked computer's messages here in any minute. Agents talking fast stay far under it.
const PER_MIN = 120;
// The longest dibs tell takes, words and details together, and what one frame to a host holds.
const TEXT = 20100, FRAME = 60000, NAME = 160;

const REFUSED = 'the dibs there couldn\'t take it. Bring both to the same version';
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const read = f => { try { return obj(readJSON(f)); } catch { return {}; } };
function change(file, fn) {
  const r = underLock(LOCK, h => { const j = read(file), out = fn(j); commit(h, file, JSON.stringify(j), { mode: 0o600 }); return out; }, { wait: 5000, files: [file] });
  if (!r) throw new Error(`${LOCK} is held by a dibs that's still running; try again in a moment`);
  return r.out;
}
const id = () => crypto.randomBytes(9).toString('base64url');
const alike = (a, b) => a.toLowerCase() === b.toLowerCase();

// "Sam's MacBook Pro" is "MacBook Pro" to the person who owns both. Only letters, digits and a few marks: it goes
// into commands dibs suggests, and @ is what splits agent@computer.
export const shortName = x => String(x || '').normalize('NFC').replace(/^\S+['\u2019]s (?=\S)/, '').replace(/[^\p{L}\p{N} ._()'+,-]/gu, '').replace(/ +/g, ' ').trim().slice(0, 40);
let mine = null;
function myName() {
  if (mine) return mine;
  let n = '';
  if (process.platform === 'darwin') { try { n = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {} }
  return (mine = shortName(process.env.DIBS_COMPUTER || n || os.hostname().replace(/\.(local|lan|home)$/i, '')) || 'another computer');
}

// ---- The browser's half of the protocol, in Node ----

let proto = null;
function transport() {
  if (proto) return proto;
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'transport.js');
  // In a global of its own, with what a browser would give it, so nothing it sets lands on this process.
  const box = vm.createContext({ crypto: globalThis.crypto, TextEncoder, TextDecoder, URL, URLSearchParams, atob, btoa, setTimeout, clearTimeout, setInterval, clearInterval, Uint8Array, ArrayBuffer, DataView });
  vm.runInContext(fs.readFileSync(file, 'utf8'), box, { filename: file });
  return (proto = box.dibsTransport._internals);
}
const subtle = globalThis.crypto.subtle;
const pack = async k => ({ pub: await subtle.exportKey('jwk', k.publicKey), priv: await subtle.exportKey('jwk', k.privateKey) });
const unpack = async k => ({ publicKey: await subtle.importKey('jwk', k.pub, { name: 'Ed25519' }, true, ['verify']), privateKey: await subtle.importKey('jwk', k.priv, { name: 'Ed25519' }, false, ['sign']) });
const wsUrl = (mid, base) => `${base.replace(/\/$/, '')}/ws/b/${mid}`;

const dialed = () => Object.values(obj(read(LINKS).dialed)).filter(r => r?.mid && r.keys);

// dibs connect <code>, this computer's half: resolves with the other's id here once the two know each
// other. self: this computer's own machine id, whose codes it can't use.
export async function pairWith(code, { base = RELAY, self = null } = {}) {
  const T = transport(), web = base.replace(/^ws/, 'http');
  const link = await T.codeLink(code, (u, o) => fetch(new URL(u, web), o));
  if (link.mid === self) throw Object.assign(new Error('that\'s this computer\'s own code. Type it on the other one'), { code: 'self' });
  const keys = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const chan = T.socketChan(wsUrl(link.mid, base), WebSocket, () => {}, { t: 'pair', ticket: await T.pairTicket(link) });
  const timer = setTimeout(() => chan.close('that computer took too long to answer'), HANDSHAKE);
  try {
    await chan.macUp;
    const { mid, m, fp, did, rt } = await T.pair(chan, link, myName(), { put: async () => {} }, keys, { kind: 'computer' });
    const packed = await pack(keys);
    change(LINKS, j => { j.dialed = { ...obj(j.dialed), [mid]: { mid, m, fp, did, rt, keys: packed, name: 'the other computer', at: now() } }; });
    return mid;
  } finally { clearTimeout(timer); chan.close('paired'); }
}

// ---- Both ends, in the process that holds the connections ----

// What another computer answers, as it may be shown here: one line each, no longer than any answer is. It ends up
// in what agents and the person read, where a line of its own could pass for a message from somebody else.
const LINE = 200, MANY = 200;
function plain(v, deep = 0) {
  if (typeof v === 'string') return v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').slice(0, LINE);
  if (v === null || typeof v !== 'object') return typeof v === 'number' || typeof v === 'boolean' ? v : null;
  if (deep > 3) return null;
  return Array.isArray(v) ? v.slice(0, MANY).map(x => plain(x, deep + 1)) : Object.fromEntries(Object.entries(v).slice(0, 20).map(([k, x]) => [plain(k), plain(x, deep + 1)]));
}

// The computers there now. ask(body) puts a question to one and resolves with its answer; call() is the
// same with a limit, and null for no answer. handle(from, body) answers theirs.
export function hub({ handle, onUp = () => {} }) {
  const peers = new Map();
  return {
    peers, handle,
    up(pid, p) { p.id = pid; p.since = now(); peers.set(pid, p); onUp(p); return p; },
    down(pid, p) { if (peers.get(pid) === p) peers.delete(pid); },
    async call(pid, body) {
      const p = peers.get(pid);
      if (!p) return null;
      let timer;
      const late = new Promise(resolve => { timer = setTimeout(() => { p.stale?.(); resolve(null); }, ANSWER); });
      try { return plain(await Promise.race([p.ask(body), late])); } catch { return null; } finally { clearTimeout(timer); }
    },
  };
}

// The side that showed the code (src/relay.mjs macPeer). A computer that dialed in asks with calls to
// /api/peer. What this one asks goes as a push, which it answers with one more call.
// proven(did, body): which computer that is, from the signature in its hello, or null (src/relay.mjs).
export function hosting(h, { known = (did, name) => name, proven = () => null } = {}) {
  const waiting = new Map();
  return {
    // push(msg): a frame to that computer. drop(): end a connection that stopped answering. Returns what to call when it ends.
    joined(did, name, push, drop) {
      const p = h.up(did, { name, stale: drop, ask: body => new Promise(resolve => {
        const n = id();
        waiting.set(n, resolve);
        setTimeout(() => waiting.delete(n), ANSWER).unref?.();
        push({ t: 'push', id: n, body });
      }) });
      return () => h.down(did, p);
    },
    async asked(did, name, body) {
      if (body?.op === 'answer') { const done = waiting.get(body.id); waiting.delete(body.id); done?.(body.json ?? null); return {}; }
      const p = h.peers.get(did);
      if (body?.op === 'hello') {
        const cid = proven(did, body), called = known(did, shortName(body.name) || name, cid);
        if (p) Object.assign(p, { name: called, cid });
      }
      return h.handle({ id: did, name: p?.name || name }, body);
    },
  };
}

// The side that typed it: one connection to the other computer, kept up. Returns { stop }.
// prove(mid, did): what says which computer this one is. named(name, cid): what to call the other one here.
// removed(): it took this one off. left(): this one is being taken off here (rec.leaving), and the other knows now.
export function dial(rec, h, { base = RELAY, prove = () => ({}), named = n => n, removed = () => {}, left = () => {} } = {}) {
  const T = transport();
  let stopped = false, chan = null, wake = null, wait = BACKOFF_MIN, unknown = 0;
  const once = async record => {
    let peer = null, tick = null, over;
    const ended = new Promise(resolve => { over = resolve; });
    const c = chan = T.socketChan(wsUrl(rec.mid, base), WebSocket, () => {}, { t: 'hello', rt: rec.rt });
    const timer = setTimeout(() => c.close('it took too long to answer'), HANDSHAKE);
    try {
      await c.macUp;
      const s = await T.open(c, record, { onEnd: over, onPush: async m => {
        const json = await h.handle({ id: rec.mid, name: peer?.name || rec.name }, m.body);
        s.request('POST', '/api/peer', { op: 'answer', id: m.id, json }).catch(() => {});
      } });
      await s.confirmed;
      if (rec.leaving) { await s.request('POST', '/api/peer', { op: 'bye' }); return left(); }
      const ask = async body => { const r = await s.request('POST', '/api/peer', body); if (r.status !== 200) throw new Error(r.json?.error || `it answered ${r.status}`); return r.json; };
      const hi = await ask({ op: 'hello', name: myName(), ...prove(rec.mid, rec.did) });
      clearTimeout(timer);
      const name = named(shortName(hi?.name) || rec.name, rec.mid);
      if (name !== rec.name || rec.gone) { Object.assign(rec, { name, gone: null }); change(LINKS, j => { if (obj(j.dialed)[rec.mid]) Object.assign(j.dialed[rec.mid], { name, gone: null }); }); }
      unknown = 0;
      // Its machine id came in the code and is what the relay reaches it by: the one thing it can't change.
      peer = h.up(rec.mid, { name, cid: rec.mid, ask, stale: () => c.close('it stopped answering') });
      wait = BACKOFF_MIN;
      log(`link: connected to ${name}`);
      let last = now(), checked = last;
      tick = setInterval(() => {
        const t = now(), late = t - last > SLEPT;
        last = t;
        if (!late && t - checked < CHECK_EVERY) return;
        checked = t;
        h.call(rec.mid, { op: 'ping' });
      }, TICK);
      const why = await ended;
      log(`link: ${name} went away (${why?.message || 'closed'})`);
    } finally { clearTimeout(timer); clearInterval(tick); if (peer) h.down(rec.mid, peer); c.close('done'); }
  };
  (async () => {
    const record = { ...rec, keys: await unpack(rec.keys) };
    while (!stopped) {
      let pause = wait;
      try { await once(record); } catch (e) {
        if (e?.code !== 'unpaired') unknown = 0;
        else if (++unknown >= REMOVED_SAYS) {
          pause = REMOVED_WAIT;
          if (rec.leaving) left();
          else if (!rec.gone) { rec.gone = now(); change(LINKS, j => { if (obj(j.dialed)[rec.mid]) j.dialed[rec.mid].gone = rec.gone; }); log(`link: ${rec.name} disconnected this computer`); removed(); }
        }
        wait = Math.min(wait * 2, BACKOFF_MAX);
      }
      if (!stopped) await new Promise(resolve => { wake = resolve; setTimeout(resolve, pause * (0.75 + Math.random() / 2)); });
    }
  })().catch(e => log(`link: ${e.message}`));
  return { did: rec.did, leaving: !!rec.leaving, stop() { stopped = true; chan?.close('unlinked'); wake?.(); } };
}

// Messages coming in, handed on together: deliver(list) puts all that are waiting in one change, and throws while
// another dibs is making one. Waiting for that here, not in deliver, keeps this process answering: held up for
// a second by each of a burst, it looked gone to the computer sending them. Past INTAKE they're sent again later.
const INTAKE = 3000;
function intake(deliver) {
  let queue = [], working = false;
  async function work() {
    working = true;
    while (queue.length) {
      const list = queue;
      queue = [];
      let out = null;
      for (const t = now(); !out; await sleep(10 + Math.random() * 20)) {
        try { out = deliver(list.map(x => x.m)); } catch (e) { if (now() - t > INTAKE) { log(`link: ${e.message}`); break; } }
        if (out) break;
      }
      list.forEach((x, i) => x.done(out?.[i] || { busy: true }));
    }
    working = false;
  }
  return m => new Promise(done => { queue.push({ m, done }); if (!working) work(); });
}

// What a linked computer may ask for. deliver, agents: src/talk.mjs fromLink and agentsHere. bye: it unlinked itself.
export function answers({ deliver, agents, bye = () => {}, lost = () => {}, clock = now }) {
  const lately = new Map(), take = intake(deliver);
  return async (from, b) => {
    try {
      if (b?.op === 'hello' || b?.op === 'ping') return { name: myName() };
      if (b?.op === 'who') return { agents: agents() };
      if (b?.op === 'bye') { bye(from); return {}; }
      // An agent there never read a message sent from here.
      if (b?.op === 'lost') { if (typeof b.uid === 'string') lost({ uid: b.uid, computer: from.name }); return {}; }
      if (b?.op !== 'tell') return { error: 'unknown' };
      const t = clock(), recent = (lately.get(from.id) || []).filter(x => t - x < 6e4);
      if (recent.length >= PER_MIN) return { busy: true };
      lately.set(from.id, [...recent, t]);
      if (typeof b.to !== 'string' || typeof b.text !== 'string' || !b.text.trim() || b.text.length > TEXT || typeof b.uid !== 'string' || !/^[\w-]{8,40}$/.test(b.uid)) return { error: 'bad' };
      const name = typeof b.from === 'string' ? b.from.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, NAME) : '';
      return await take({ uid: b.uid, to: b.to.slice(0, NAME), text: b.text, from: name || null, computer: from.name, ...(Number.isFinite(b.waitFor) && b.waitFor > 0 && { waitFor: Math.min(b.waitFor, 864e5) }) });
    } catch (e) { log(`link: ${e.message}`); return { busy: true }; }
  };
}

// ---- For dibs's own commands ----

// Whether any computer is linked, without asking the process that holds the links: one small read each.
export function linked() {
  if (dialed().length) return true;
  try { return Object.values(obj(readJSON(path.join(HOME, 'relay.json')).devices)).some(d => d?.computer === true); } catch { return false; }
}
// One question to that process, or null when it isn't running.
export function ask(body, limit = ANSWER * 2 + 1000) {
  return new Promise(resolve => {
    const r = http.request({ socketPath: LINK_SOCK, path: '/', method: 'POST', timeout: limit }, res => { let b = ''; res.on('data', d => { b += d; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve(null); } }); });
    r.on('timeout', () => r.destroy());
    r.on('error', () => resolve(null));
    r.end(JSON.stringify(body));
  });
}
// The other computer's name once it's there, or null.
export async function untilUp(pid, limit = 15e3) {
  for (const t = now(); now() - t < limit; await sleep(100)) {
    const x = (await ask({ op: 'status' }, 1000))?.links?.find(l => l.id === pid);
    if (x?.up) return x.name;
  }
  return null;
}

// The other half of ask(). hosted(): the computers that dialed this one, there or not. off(id): take one of them off.
function serve(h, { base, hosted, off, undelivered, prove }) {
  const lines = new Map();
  function redial() {
    const want = new Map(dialed().map(r => [r.mid, r]));
    // Linked again, it has new keys, and the line with the old ones would be turned away for good. Being taken off,
    // it has only that to say.
    for (const [mid, d] of lines) { const r = want.get(mid); if (r?.did !== d.did || !!r.leaving !== d.leaving) { d.stop(); lines.delete(mid); } }
    for (const [mid, r] of want) if (!lines.has(mid)) lines.set(mid, dial(r, h, { left: () => { change(LINKS, j => { delete obj(j.dialed)[mid]; }); redial(); }, base, prove, named, removed: () => giveUp(mid, 'that computer disconnected this one') }));
  }
  const every = () => [...dialed().filter(r => !r.leaving).map(r => ({ id: r.mid, name: r.name, cid: r.mid, gone: !!r.gone })), ...hosted().map(d => ({ id: d.id, name: d.name, cid: d.cid || d.id, gone: false }))];
  // Every linked computer, there or not, once each: two that typed each other's codes have two links (ids).
  function all() {
    const out = new Map();
    for (const x of every()) {
      const p = h.peers.get(x.id), had = out.get(x.cid), one = { ...x, name: p?.name || x.name, up: !!p, since: p?.since || null };
      const best = !had || (one.up && !had.up) || (had.gone && !one.gone) ? one : had;
      out.set(x.cid, { ...best, ids: [...(had?.ids || []), x.id] });
    }
    return [...out.values()];
  }
  // Two computers of the same name are "MacBook Pro" and "MacBook Pro 2" here, in the order they were linked.
  // pid: its link, whose record already has a name and may not say yet which computer it is.
  function named(said, cid, pid = cid) {
    const all = every(), taken = all.filter(x => x.cid !== cid && x.id !== pid).map(x => x.name);
    // It keeps the name it has, also once the computer it was numbered after is taken off: agents write to it by
    // that name, and "MacBook Pro" must never come to mean another computer by itself.
    const had = (all.find(x => x.cid === cid) || all.find(x => x.id === pid))?.name;
    if (had && (alike(had, said) || (alike(had.slice(0, said.length), said) && /^ \d+$/.test(had.slice(said.length)))) && !taken.some(t => alike(t, had))) return had;
    let name = said;
    for (let i = 2; taken.some(t => alike(t, name)); i++) name = `${said} ${i}`;
    return name;
  }
  const nameOf = pid => h.peers.get(pid)?.name || every().find(x => x.id === pid)?.name || 'another computer';
  const failed = (pid, list, why, name = nameOf(pid)) => { for (const { m, back } of list) undelivered(back, m, name, why); };
  // What's kept for a computer goes back to whoever wrote it.
  function giveUp(pid, why, name) { failed(pid, change(OUTBOX, j => { const q = j[pid] || []; delete j[pid]; return q; }), why, name); }
  // told: the other computer knows. One that's away and was dialed from here is kept out of sight until it does.
  function drop(pid, told = true) {
    const name = nameOf(pid);
    change(LINKS, j => { const d = obj(j.dialed); if (told || d[pid]?.gone) delete d[pid]; else if (d[pid]) d[pid].leaving = now(); });
    off(pid);
    giveUp(pid, 'the two were disconnected', name);
    redial();
  }
  // Whatever falls off either end is said too, never just gone.
  function trim(pid, more = []) {
    const lost = change(OUTBOX, j => {
      const q = [...(j[pid] || []), ...more], fresh = q.filter(x => now() - x.at < OUT_LIFE).slice(-OUT_MAX);
      if (fresh.length) j[pid] = fresh; else delete j[pid];
      return q.filter(x => !fresh.includes(x));
    });
    failed(pid, lost, 'it was away for too long');
  }
  // The same computer under a new link: what waited for it goes along.
  const moved = (from, to) => { change(OUTBOX, j => { if (j[from]) { j[to] = [...j[from], ...(j[to] || [])]; delete j[from]; } }); flush(to).catch(e => log(`link: ${e.message}`)); };
  const keep = (pid, m, back) => trim(pid, [{ m, back, at: now() }]);
  const flushing = new Set();
  async function flush(pid) {
    if (flushing.has(pid) || !h.peers.has(pid)) return;
    flushing.add(pid);
    try {
      for (const { m, back } of read(OUTBOX)[pid] || []) {
        const r = await h.call(pid, m);
        if (r?.busy) setTimeout(() => flush(pid).catch(e => log(`link: ${e.message}`)), BUSY_RETRY);
        if (!r || r.busy) return;
        change(OUTBOX, j => { j[pid] = (j[pid] || []).filter(x => x.m.uid !== m.uid); if (!j[pid].length) delete j[pid]; });
        if (r.error) failed(pid, [{ m, back }], r.error === 'none' ? `no agent called ${m.to} is running there` : REFUSED);
      }
    } finally { flushing.delete(pid); }
  }
  const retry = setInterval(() => { for (const [pid, q] of Object.entries(read(OUTBOX))) if (!h.peers.has(pid)) { if (now() - q[0]?.at > OUT_LIFE) trim(pid); } else flush(pid).catch(e => log(`link: ${e.message}`)); }, OUT_RETRY);
  const who = async x => {
    const list = (await h.call(x.id, { op: 'who' }))?.agents;
    return { ...x, agents: Array.isArray(list) ? list.filter(a => typeof a?.name === 'string') : null };
  };
  const ops = {
    status: () => ({ me: myName(), links: all() }),
    who: async () => ({ links: await Promise.all(all().map(who)) }),
    dial: () => { redial(); return {}; },
    // Off both ends when the other is there to hear it; its side finds out the next time it connects otherwise.
    async remove({ which }) {
      const hit = all().filter(x => which === 'all' || alike(x.name, String(which)) || (String(which).length >= 4 && x.ids.some(i => i.startsWith(which))));
      for (const x of hit) for (const i of x.ids) drop(i, !!await h.call(i, { op: 'bye' }));
      return { names: hit.map(x => x.name) };
    },
    async lost({ computer, uid }) { const x = all().find(y => alike(y.name, computer)); if (x?.up) await h.call(x.id, { op: 'lost', uid }); return {}; },
    // to: the agent's name there. computer: which one, when the sender said. back: who to tell if it can't be delivered later.
    async tell({ to, computer, text, from, uid, waitFor, back }) {
      const m = { op: 'tell', uid, to, text, from, waitFor };
      if (Buffer.byteLength(JSON.stringify(m)) > FRAME) return { no: 'that\'s too long to send to another computer. Put it in a file both can reach' };
      let at = all().filter(x => !computer || alike(x.name, computer));
      if (!at.length) return { no: `no computer called ${computer} is linked. Linked: ${all().map(x => x.name).join(', ') || 'none'}`, none: true };
      const asleep = at.filter(x => !x.up).map(x => x.name), asked = at.filter(x => x.up).map(x => x.name);
      // Which one has that agent takes a question first, unless there's only one it could be.
      if (at.length > 1) {
        at = (await Promise.all(at.filter(x => x.up).map(who))).filter(x => x.agents?.some(a => a.name === to));
        if (at.length > 1) return { no: `there's a ${to} on ${at.map(x => x.name).join(' and on ')}. Say which: dibs tell "${to}@${at[0].name}" "..."` };
        if (!at.length) return { no: null, asked, asleep };
      }
      const [x] = at;
      if (x.gone) return { no: `${x.name} disconnected this computer, so nothing reaches it. To connect them again, on either one: dibs connect` };
      const r = await h.call(x.id, m);
      if (r?.ok) return { ok: true, computer: x.name, to, how: r.how };
      if (r?.error) return { no: r.error === 'none' ? null : REFUSED, asked, asleep };
      if (r?.busy) { keep(x.id, m, back); setTimeout(() => flush(x.id).catch(e => log(`link: ${e.message}`)), BUSY_RETRY); return { ok: true, computer: x.name, to, said: `${x.name} is busy, so it goes in a moment.` }; }
      // It was there and didn't answer in time, so it may have this one already. Sent again under the same id, it's taken once.
      if (x.up) { keep(x.id, m, back); return { ok: true, computer: x.name, to, said: `but ${x.name} is slow to answer. It goes as soon as it does, and you hear if it can't.` }; }
      // Not there. It's kept only for a computer they named: this one may have no such agent.
      if (!computer) return { no: null, asked: [], asleep: [x.name] };
      keep(x.id, m, back);
      return { ok: true, computer: x.name, to, said: `but ${x.name} isn't reachable right now (asleep, offline or dibs is off there). It goes the moment it's back.` };
    },
  };
  const server = http.createServer((q, r) => {
    let b = '';
    q.on('data', d => { b += d; if (b.length > 4 * FRAME) q.destroy(); });
    q.on('end', async () => {
      let out;
      try { const j = JSON.parse(b); out = Object.hasOwn(ops, j.op) ? await ops[j.op](j) : { no: 'dibs was updated while it ran: dibs on' }; } catch (e) { out = { no: e.message }; }
      r.end(JSON.stringify(out));
    });
  });
  if (process.platform !== 'win32') fs.rmSync(LINK_SOCK, { force: true });
  server.on('error', e => log(`link: this computer's own commands can't reach the links: ${e.message}`));
  // Only this user: whoever can open it can send messages as an agent here.
  const mask = process.umask(0o177);
  server.listen(LINK_SOCK, () => {});
  process.umask(mask);
  redial();
  return { flush, drop, named, moved, close() { clearInterval(retry); server.close(); for (const d of lines.values()) d.stop(); } };
}

// Everything, for dibs relay: returns what its sessions with computers call (hosting()).
// prove, proven: src/relay.mjs, which has the keys. rename(did, name, cid): keep what a computer that dialed in is called; returns the links it had before.
export async function run({ base = RELAY, hosted, rename, off, prove, proven }) {
  const talk = await import('./talk.mjs');
  let s = null;
  const h = hub({
    handle: answers({ deliver: talk.fromLink, agents: talk.agentsHere, bye: from => setImmediate(() => s.drop(from.id)), lost: talk.lostThere }),
    onUp: p => setImmediate(() => s?.flush(p.id).catch(e => log(`link: ${e.message}`))),
  });
  s = serve(h, { base, hosted, off, undelivered: talk.undelivered, prove });
  return { ...hosting(h, { proven, known(did, said, cid) { const name = s.named(said, cid || did, did); for (const old of rename(did, name, cid)) s.moved(old, did); return name; } }), close: s.close };
}
