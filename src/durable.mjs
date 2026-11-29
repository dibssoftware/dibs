// Files that survive a crash, a full disk or a power cut, and a broken one put right.
//
// On 2026-10-14 the state file was found unreadable, set aside as state.json.corrupt-*, and
// dibs started fresh: every lease and waiter it tracked was forgotten. The copy set aside
// parses fine. Two writers then shared one state.json.tmp and a live holder's lock could be
// taken after 30 s at high load, so one writer's half-written temp file was renamed into place
// while the other was still writing it, a reader caught it half done, and by the time it
// copied the file the write had finished. Per-process temporary files (src/lock.mjs commit) and
// locks never taken from a live owner closed that hole; this is what's left:
//
// - writeWhole: a temporary copy, flushed to disk (fsync), then renamed over the file, so after
//   a power cut the file is the old one or the new one, never empty or half there. (macOS's fsync
//   leaves the drive's own cache unflushed; the copy below covers what that misses.)
// - keepLast: before a locked write replaces a file, the version it replaces stays as
//   <file>.bak (a hard link: no copy, no space), so there's always a last good copy.
// - heal: under the file's lock, a file that doesn't parse is set aside as <file>.corrupt-<ms>
//   and the last good copy put back, or, with none, the file is moved aside so its reader starts
//   empty. Either way an event says what came back and what was lost (src/alerts.mjs shows it).
//
// Node built-ins and src/util.mjs only (as src/lock.mjs): the guard hook loads src/lock.mjs, which loads this.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMainThread, threadId } from 'node:worker_threads';
import { fakeFull } from './util.mjs';

const HOME = process.env.DIBS_HOME || path.join(os.homedir(), '.dibs');
// Ids a file hands out (seq) skip this far past the restored copy's, so an id given out in the
// change that was lost (a job that may still be running) is never given to another.
export const SEQ_SKIP = 100;

export const bakOf = file => `${file}.bak`;
const tmpOf = file => `${file}.${process.pid}${isMainThread ? '' : `.t${threadId}`}.tmp`;

// Writes text to a new file and flushes it to disk before returning, so the rename that follows
// never puts an empty file in place. The folder isn't flushed after the rename: that only decides
// whether a power cut leaves the new file or the old one, and either is whole. Flushing both cost
// 11 ms a write on a loaded Mac (2026-11-29), held under the state lock; the file alone, about 7.
export function writeSynced(file, text, mode) {
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
  const fd = fs.openSync(file, 'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// A whole file, for a writer without a lock: written aside, flushed, renamed into place. A write
// cut short (a full disk) leaves the old file and no temporary one.
export function writeWhole(file, text, { mode } = {}) {
  const tmp = tmpOf(file);
  try { writeSynced(tmp, text, mode); fs.renameSync(tmp, file); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
}

// The version about to be replaced stays as <file>.bak. Best effort: no file yet, or a file
// system without hard links, just means no copy this time.
export function keepLast(file) {
  const tmp = `${bakOf(file)}.${process.pid}${isMainThread ? '' : `.t${threadId}`}.tmp`;
  try { fs.linkSync(file, tmp); fs.renameSync(tmp, bakOf(file)); }
  catch { try { fs.rmSync(tmp, { force: true }); } catch {} }
}

// The parsed object, or undefined when the text isn't a whole JSON object. An empty file is
// broken too: it's what a power cut leaves of a file renamed into place before it reached the disk.
export function parsed(text) {
  try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : undefined; } catch { return undefined; }
}

// <file>.bak when it parses: { v, raw, at } (at: when that copy was written), else null.
export function lastGood(file) {
  try {
    const raw = fs.readFileSync(bakOf(file), 'utf8');
    const v = parsed(raw);
    return v ? { v, raw, at: fs.statSync(bakOf(file)).mtimeMs } : null;
  } catch { return null; }
}

// A JSON file read without its lock: one that doesn't parse reads as its last good copy until the
// next holder of its lock puts that copy back (heal), so a list never shows empty in between. A
// missing file throws ENOENT and a broken one with no copy a SyntaxError, as JSON.parse(readFileSync) did.
export function readJSON(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const v = parsed(raw) || lastGood(file)?.v;
  if (v) return v;
  JSON.parse(raw);
  throw new SyntaxError(`${file} isn't a JSON object`);
}

// What a restored copy holds, in words a person can check: "3 leases, 2 queue".
export function contents(v) {
  return Object.entries(v || {}).filter(([, x]) => Array.isArray(x)).map(([k, x]) => `${x.length} ${k}`).join(', ');
}

// Puts a broken file right, under its lock. Returns what it did ({ file, saved, from, kept }), or
// null when the file is missing or whole. A full disk is thrown (the caller says exit 74 as for
// any write); anything else leaves the file as it was, for dibs doctor to report.
export function heal(file, { by } = {}) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
  if (parsed(raw)) return null;
  const saved = `${file}.corrupt-${Date.now()}`;
  const good = lastGood(file);
  try {
    if (good) {
      fs.linkSync(file, saved);   // the broken bytes, kept as they were for whoever looks
      if (typeof good.v.seq === 'number') good.v.seq += SEQ_SKIP;
      try { fakeFull('state'); writeWhole(file, JSON.stringify(good.v, null, 1)); }
      catch (e) { fs.rmSync(saved, { force: true }); throw e; }   // tried again by the next holder: one copy, not one a try
    } else fs.renameSync(file, saved);
  } catch (e) {
    if (e.code === 'ENOSPC' || e.code === 'EDQUOT') throw e;
    return null;
  }
  const done = { file, saved, size: Buffer.byteLength(raw), from: good?.at ?? null, kept: good ? contents(good.v) : '' };
  note({ kind: 'recovered', ...done, ...(by && { by }) });
  if (!by) process.stderr.write(`dibs: ${path.basename(file)} was unreadable (cut short or garbled). ${good
    ? `Put back its copy from ${new Date(good.at).toLocaleString()}; changes after that are lost.` : 'With no earlier copy, it starts empty.'}`
    + ` The broken file is kept at ${saved}; dibs alerts has the details.\n`);
  return done;
}

// One line in the event log (src/events.mjs's file, written the same way), so the alerts and
// dibs history see it. No secrets here: paths, sizes, times and counts.
export function note(e) {
  try { fs.appendFileSync(path.join(HOME, 'events.jsonl'), JSON.stringify({ at: Date.now(), ...e }) + '\n'); } catch {}
}

// The lines of a .jsonl file that parse. A line cut short (a crash or a full disk mid-append) is
// skipped, and when the next append ran onto the end of it, the whole line after it is kept: it
// starts with the same first key as the broken one (every line of a log does), which an object
// nested inside the broken one doesn't.
export function jsonLines(text) {
  const out = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    const v = parsed(l);
    if (v) { out.push(v); continue; }
    const head = l.match(/^\{"[^"]*":/)?.[0];
    for (let i = head ? l.indexOf(head, 1) : -1; i > 0; i = l.indexOf(head, i + 1)) {
      const w = parsed(l.slice(i));
      if (w) { out.push(w); break; }
    }
  }
  return out;
}
