// Files and links that travel with a message (dibs say --file, dibs tell --link, ...).
//
// A file is copied at send into ~/.dibs/media, named by a hash of its bytes, so what the
// person or another agent opens is what was sent, even after the original changes or goes:
//   media/<id>/<name>    the bytes, under the name it was sent with (a second name is a hard link)
//   media/<id>.json      { id, kind, mime, size, at }, touched at every send
// A link is a grant for one path on this Mac, read live: media/links/<id>.json { id, path,
// isDir, name, at }. Reads under it resolve every link and must land inside the granted path.
//
// No lock: every write is a whole file renamed into place, and one id names the same bytes
// whoever writes them. Secret-looking files (SECRET, as src/remote.mjs keeps them home) are
// refused at send, never listed under a link and never served from one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './config.mjs';
import { SECRET } from './remote.mjs';
import { die, now, size as sized } from './util.mjs';

export const MEDIA = path.join(HOME, 'media');
const LINKS = path.join(MEDIA, 'links');
// A PDF report, a CSV export or a set of screenshots fits well under this. Past it a file is a
// build product, not something to read on a phone, and through the relay it would take a dozen
// round trips of RELAY_CHUNK each: share it live with --link instead.
export const MAX_FILE = 25 * 1024 ** 2;
// Every attachment kept, together. This Mac runs near its 5 GB disk floor, and a week of
// attachments must never be what pushes it under.
export const MAX_STORE = 500 * 1024 ** 2;
// As long as the messages that carry them (KEEP_FOR in src/talk.mjs).
const KEEP_FOR = 7 * 24 * 36e5;
// More than this in one message is a folder: send it with --link.
export const MAX_ATTACH = 10;
// A folder listing past this many entries is cut short and says so.
const MAX_LIST = 2000;
// Through the relay a file comes in pieces of at most this many bytes. Base64 grows it by a
// third, and the answer must fit the relay's largest frame (4 MiB, src/relay.mjs BUCKETS).
export const RELAY_CHUNK = 2 * 1024 ** 2;

const EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', svg: 'image/svg+xml',
  pdf: 'application/pdf', csv: 'text/csv', tsv: 'text/tab-separated-values', md: 'text/markdown', markdown: 'text/markdown',
  txt: 'text/plain', log: 'text/plain', json: 'application/json', html: 'text/html', htm: 'text/html', zip: 'application/zip',
  mov: 'video/quicktime', mp4: 'video/mp4', m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav',
};
// Types a browser may show in place. Anything else (HTML above all, which would run in the
// page's own origin) is served as a download.
const INLINE = /^(image\/(png|jpeg|gif|webp|heic|heif|bmp|svg\+xml)|application\/pdf|application\/json|text\/(plain|csv|tab-separated-values|markdown)|video\/(mp4|quicktime)|audio\/(mp4|mpeg|wav))$/;
export const mimeOf = name => EXT[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
export const inline = mime => INLINE.test(mime);
export function kindOf(name, mime = mimeOf(name)) {
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'text/csv' || mime === 'text/tab-separated-values') return 'csv';
  if (mime === 'text/markdown') return 'report';
  return 'file';
}

// The name a file is kept and shown under: its own, without anything a path or a terminal reads.
const cleanName = n => path.basename(String(n)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}/\\]+/gu, ' ').trim().slice(0, 120) || 'file';
const FILE_ID = /^[0-9a-f]{32}$/;
const LINK_ID = /^[A-Za-z0-9_-]{22}$/;

// Why this path may not leave the Mac, or null.
// SECRET reads / between folders: a Windows path's backslashes become / first, or C:/Users/x/id_ed25519 written with backslashes went out.
const fwd = x => String(x).replace(/\\/g, '/');
function refusal(p, real) {
  if (SECRET.test(fwd(p)) || SECRET.test(fwd(real)) || SECRET.test(`${fwd(real)}/`)) return `${p} looks like it holds keys or passwords, so dibs won't send it. Send what the reader needs instead (a redacted copy, or the line that matters in the message).`;
  const home = fs.realpathSync(HOME);
  if (real === home || real.startsWith(home + path.sep)) return `${p} is inside dibs's own folder, which holds its tokens, so dibs won't send it.`;
  return null;
}

function realOrDie(p) {
  try { return fs.realpathSync(p); } catch { return die(`${p} doesn't exist (or can't be read). Nothing was sent.`); }
}

// One file into the store: { id, kind, name, size, mime }. as: 'report' marks markdown as a report.
function keep(p, as) {
  const real = realOrDie(p);
  const why = refusal(p, real);
  if (why) die(`${why} Nothing was sent.`);
  const st = fs.statSync(real);
  if (st.isDirectory()) die(`${p} is a folder. Share a folder live with --link ${p}. Nothing was sent.`);
  if (!st.isFile()) die(`${p} isn't a regular file. Nothing was sent.`);
  if (st.size > MAX_FILE) die(`${p} is ${sized(st.size)}; a message carries files up to ${sized(MAX_FILE)}. Share it live instead: --link ${p}. Nothing was sent.`);
  const data = fs.readFileSync(real);
  const id = crypto.createHash('sha256').update(data).digest('hex').slice(0, 32);
  const name = cleanName(p);
  const mime = as === 'report' ? 'text/markdown' : mimeOf(name);
  const kind = as === 'report' ? 'report' : kindOf(name, mime);
  const dir = path.join(MEDIA, id), file = path.join(dir, name), meta = path.join(MEDIA, `${id}.json`);
  const had = fs.existsSync(meta);
  if (!had && stored() + data.length > MAX_STORE) die(`dibs keeps at most ${sized(MAX_STORE)} of attachments, and this would pass it. Older ones go after a week; share this one live with --link ${p}. Nothing was sent.`);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(file)) {
    // Never a .tmp: a send that died mid-write leaves part of the bytes under that name.
    const other = fs.readdirSync(dir).find(n => !n.endsWith('.tmp'));
    if (other) fs.linkSync(path.join(dir, other), file);
    else { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); }
  }
  writeJson(meta, { id, kind, mime, size: data.length, at: now() });
  return { id, kind, name, size: data.length, mime };
}

// A live share of one file or folder: { id, kind: 'link', name, size, mime, isDir, path }.
function grant(p) {
  const real = realOrDie(p);
  const why = refusal(p, real);
  if (why) die(`${why} Nothing was sent.`);
  if (real === '/' || real === fs.realpathSync(os.homedir())) die(`${p} would share everything in it. Link the folder that holds what you mean. Nothing was sent.`);
  const st = fs.statSync(real);
  const id = crypto.randomBytes(16).toString('base64url');
  const name = cleanName(real) || real;
  const isDir = st.isDirectory();
  fs.mkdirSync(LINKS, { recursive: true });
  writeJson(path.join(LINKS, `${id}.json`), { id, path: real, isDir, name, at: now() });
  return { id, kind: 'link', name, size: isDir ? 0 : st.size, mime: isDir ? 'inode/directory' : mimeOf(name), isDir, path: real };
}

function writeJson(file, v) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v));
  fs.renameSync(tmp, file);
}

// What the store holds now, after letting go of what's older than a week.
function stored(t = now()) {
  let total = 0;
  let names = [];
  try { names = fs.readdirSync(MEDIA); } catch { return 0; }
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const f = path.join(MEDIA, n);
    try {
      const m = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (t - m.at > KEEP_FOR) { fs.rmSync(path.join(MEDIA, m.id), { recursive: true, force: true }); fs.rmSync(f, { force: true }); continue; }
      total += m.size || 0;
    } catch {}
  }
  try {
    for (const n of fs.readdirSync(LINKS)) {
      const f = path.join(LINKS, n);
      try { if (t - JSON.parse(fs.readFileSync(f, 'utf8')).at > KEEP_FOR) fs.rmSync(f, { force: true }); } catch {}
    }
  } catch {}
  return total;
}

// The flags dibs say, tell and poll share: --file, --report, --link. Returns the args left over
// and the list asked for, [{ path, as }].
export function takeFlags(args) {
  const rest = [], want = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const as = a === '--file' ? 'file' : a === '--report' ? 'report' : a === '--link' ? 'link' : null;
    if (!as) { rest.push(a); continue; }
    const p = args[++i];
    if (!p) die(`${a} needs a path: dibs say "..." ${a} ./out/${as === 'report' ? 'report.md' : as === 'link' ? 'screenshots' : 'chart.png'}`);
    want.push({ path: p, as });
  }
  if (want.length > MAX_ATTACH) die(`that's ${want.length} attachments; one message carries up to ${MAX_ATTACH}. Put them in a folder and share it with --link. Nothing was sent.`);
  return { rest, want };
}

// Every one checked before any is kept, so one refusal sends nothing.
export function attach(want) {
  for (const w of want) { const real = realOrDie(w.path); const why = refusal(w.path, real); if (why) die(`${why} Nothing was sent.`); }
  return want.map(w => (w.as === 'link' ? grant(w.path) : keep(w.path, w.as)));
}

// Where an agent on this Mac reads an attachment.
export const localPath = a => (a.kind === 'link' ? a.path : path.join(MEDIA, a.id, a.name));

// A stored file by id: { file, meta } or null.
export function fileOf(id) {
  if (!FILE_ID.test(String(id))) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(MEDIA, `${id}.json`), 'utf8'));
    const dir = path.join(MEDIA, id);
    const name = fs.readdirSync(dir).find(n => !n.endsWith('.tmp'));
    return name ? { file: path.join(dir, name), meta: { ...meta, name } } : null;
  } catch { return null; }
}

// What a link reads at rel (a path under it, '' for itself): { dir: listing } or { file, meta },
// { refused } for a path that leaves the grant or looks secret, null for an unknown link or a missing path.
export function linkOf(id, rel = '') {
  if (!LINK_ID.test(String(id))) return null;
  let g;
  try { g = JSON.parse(fs.readFileSync(path.join(LINKS, `${id}.json`), 'utf8')); } catch { return null; }
  if (now() - g.at > KEEP_FOR) return null;
  if (typeof rel !== 'string' || rel.includes('\0') || path.isAbsolute(rel)) return { refused: 'path is relative to the shared folder' };
  let real;
  try { real = fs.realpathSync(path.resolve(g.path, rel)); } catch { return null; }
  // Inside the grant after every link is resolved: no .., no symlink out.
  if (real !== g.path && !(g.isDir && real.startsWith(g.path + path.sep))) return { refused: 'that path is outside what was shared' };
  if (refusal(real, real)) return { refused: 'that file looks like it holds keys or passwords, so dibs won\'t serve it' };
  const st = fs.statSync(real);
  const name = path.basename(real);
  if (st.isDirectory()) return { dir: listing(g, real) };
  if (!st.isFile()) return { refused: 'that isn\'t a regular file' };
  const mime = mimeOf(name);
  return { file: real, meta: { id, name, mime, kind: kindOf(name, mime), size: st.size, at: st.mtimeMs } };
}

function listing(g, real) {
  const rel = path.relative(g.path, real);
  let ents = fs.readdirSync(real, { withFileTypes: true }).filter(e => !SECRET.test(path.join(real, e.name)) && !SECRET.test(`${path.join(real, e.name)}/`));
  const more = ents.length > MAX_LIST;
  ents = ents.sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_LIST);
  const entries = [];
  for (const e of ents) {
    let st;
    // A symlink that points out of the share isn't listed: it couldn't be opened anyway.
    try { const r = fs.realpathSync(path.join(real, e.name)); if (r !== g.path && !r.startsWith(g.path + path.sep)) continue; st = fs.statSync(r); } catch { continue; }
    const isDir = st.isDirectory();
    const mime = isDir ? 'inode/directory' : mimeOf(e.name);
    entries.push({ name: e.name, path: rel ? `${rel}/${e.name}` : e.name, isDir, size: isDir ? 0 : st.size, mtime: Math.round(st.mtimeMs), kind: isDir ? 'folder' : kindOf(e.name, mime), mime });
  }
  return { id: g.id, name: g.name, root: g.path, path: rel, isDir: true, entries, ...(more && { more: true }) };
}

// A byte range as HTTP's Range header or the relay's ?range= says it ("bytes=0-99", "0-99", "100-",
// "-500"), within size: { start, end } inclusive, null for the whole file, false for one that can't be met.
export function rangeOf(v, size) {
  if (v == null || v === '') return null;
  const m = /^(?:bytes=)?(\d*)-(\d*)$/.exec(String(v).trim());
  if (!m || (m[1] === '' && m[2] === '')) return false;
  let start, end;
  if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  return start <= end && start < size ? { start, end } : false;
}

export function readRange(file, start, end) {
  const buf = Buffer.alloc(end - start + 1);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
  return buf;
}
