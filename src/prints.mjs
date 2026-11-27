// Fingerprints of the stored secrets' values (src/vault.mjs), so dibs can spot a value in a
// command, an edit, an event or a command's output without ever loading the values themselves.
// The guard reads only this one small file, and only when it exists (no secrets set: no cost).
//
// Each value is kept as its length, a keyed rolling hash (to find candidates in one pass over a
// text) and a salted SHA-256 cut to 64 bits (to confirm one). Both keys are random per machine.
// The file is the person's alone (0600). It does let someone who can read it test guesses
// offline, so a short, guessable value is weakly protected; docs/secrets.md says so.
// Values shorter than MIN_LEN aren't fingerprinted: they'd turn up by chance in ordinary text.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './config.mjs';

export const FILE = path.join(HOME, 'prints.json');
export const MIN_LEN = 8;
// A prime under 2^31: with a base under 2^16, every product stays exact in a double.
const MOD = 2147483647;

const confirm = (salt, s) => crypto.createHash('sha256').update(salt).update(s).digest('hex').slice(0, 16);
function rolling(s, base) {
  let r = 0;
  for (let i = 0; i < s.length; i++) r = (r * base + s.charCodeAt(i)) % MOD;
  return r;
}

// The fingerprints for these values, { name: value }, with fresh keys. Written whole.
export function writePrints(values) {
  const salt = crypto.randomBytes(16).toString('hex');
  const base = 257 + crypto.randomInt(60000);
  const prints = Object.entries(values).filter(([, v]) => typeof v === 'string' && v.length >= MIN_LEN)
    .map(([name, v]) => ({ name, len: v.length, r: rolling(v, base), h: confirm(salt, v) }));
  if (!prints.length) { fs.rmSync(FILE, { force: true }); cache = null; return; }
  fs.mkdirSync(HOME, { recursive: true });
  const tmp = `${FILE}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ salt, base, prints }), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
  cache = null;
}

// The fingerprints as on disk, reread only when the file changes. null with none set.
let cache = null;
export function readPrints() {
  let st;
  try { st = fs.statSync(FILE); } catch { cache = null; return null; }
  if (cache && cache.mtime === st.mtimeMs && cache.size === st.size) return cache.p;
  try {
    const p = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!p || !Array.isArray(p.prints) || typeof p.salt !== 'string' || !Number.isInteger(p.base)) return null;
    cache = { mtime: st.mtimeMs, size: st.size, p };
    return p;
  } catch { return null; }
}

// Where stored values appear in text: [{ name, at, len }], left to right, not overlapping.
export function find(text, p = readPrints()) {
  if (!p || typeof text !== 'string' || !text) return [];
  const byLen = new Map();
  for (const x of p.prints) {
    if (!byLen.has(x.len)) byLen.set(x.len, new Map());
    const m = byLen.get(x.len);
    if (!m.has(x.r)) m.set(x.r, []);
    m.get(x.r).push(x);
  }
  const hits = [];
  for (const [len, want] of byLen) {
    if (text.length < len) continue;
    let pow = 1;
    for (let i = 1; i < len; i++) pow = (pow * p.base) % MOD;
    let r = rolling(text.slice(0, len), p.base);
    for (let i = 0; ; i++) {
      const c = want.get(r);
      if (c) {
        const h = confirm(p.salt, text.slice(i, i + len));
        const x = c.find(y => y.h === h);
        if (x) hits.push({ name: x.name, at: i, len });
      }
      if (i + len >= text.length) break;
      r = (r - (text.charCodeAt(i) * pow) % MOD + MOD) % MOD;
      r = (r * p.base + text.charCodeAt(i + len)) % MOD;
    }
  }
  hits.sort((a, b) => a.at - b.at || b.len - a.len);
  const out = [];
  for (const h of hits) if (!out.length || h.at >= out.at(-1).at + out.at(-1).len) out.push(h);
  return out;
}

// The names of the stored secrets whose values appear in any of these texts.
export const leaked = (...texts) => [...new Set(texts.flatMap(t => find(t).map(h => h.name)))];

// The text with every stored value in it replaced by [secret NAME].
export function redact(text, p = readPrints()) {
  const hits = find(text, p);
  if (!hits.length) return text;
  let out = '', from = 0;
  for (const h of hits) { out += text.slice(from, h.at) + `[secret ${h.name}]`; from = h.at + h.len; }
  return out + text.slice(from);
}
