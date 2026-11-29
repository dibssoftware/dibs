// How far a running job is, in its own words. On 2026-11-27 a solver run held
// the machine for 7 hours while a test waited 6 hours behind it, every board
// said "time left unknown", and nothing knew the run was going at a sixth of
// its usual speed until an agent asked. A job says how far it is two ways:
//   dibs progress 40%, or dibs progress 1200/9000 "flops solved", from inside
//     the job (dibs run sets DIBS_LEASE there), or from anywhere with --job <id>
//     (src/progress.mjs hands those here)
//   lines in its own output that only a progress display prints: "[ 40%]",
//     "[12/300]", a tqdm bar, "Progress: 40%". Read only when the output goes to
//     a file (Claude Code's tool calls and background tasks), from the file:
//     the job's output never passes through dibs, so nothing about how it runs
//     changes, and dibs keeps the number, never the text.
// Each reading goes on the lease (progress) with a few earlier ones, so the
// board can say "40% done, about 2 hr left" from the job's own rate, and see
// when that rate falls far below where it was, or a job runs several times as
// long as the same command usually takes (slowness). Nothing is ever stopped
// for it: the alert and the agent's notice say so, and whoever owns it decides.
//
// Pure, apart from outputWatch's reads of the job's output file: the state is
// written by whoever calls (src/commands.mjs run, src/progress.mjs).
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { now, runsOf } from './util.mjs';

const MIN = 6e4;
// Readings closer together than this replace each other, so a script reporting
// every item doesn't fill the lease with them.
const SAMPLE_GAP = 30e3;
// Readings kept per job: at least 24 minutes of them at SAMPLE_GAP, far more for a job that reports less often.
const KEEP = 48;
// A script reporting in a loop writes the state at most this often, unless it reaches 100%.
export const WRITE_GAP = 2e3;
// A time left comes from the rate over about this long, so a job that slowed is
// believed within minutes, and one slow item doesn't swing it.
const RATE_WINDOW = 20 * MIN;
// Slowness is judged over at least this long, and over at least STEPS of the
// job's own reports: a job that reports every 10% isn't stalled between them.
const SLOW_WINDOW = 30 * MIN;
const STEPS = 4;
// Under a quarter of its earlier rate is far below it, not a harder stretch of the same work.
const SLOW_RATIO = 4;
// Run this many times the same command's usual time, and at least LONG_OVER past it, is long.
const LONG_TIMES = 3;
export const LONG_OVER = 30 * MIN;
// A usual time needs this many past runs that finished: one or two are no history.
const LONG_RUNS = 3;
// A job that usually gets less CPU than this (it mostly waits on the network or a device)
// can't be judged by what it gets: a quiet stretch is normal for it.
const CPU_FLOOR = 0.25;
// Under this many cores is next to nothing: a job getting it looks stuck rather than starved.
const CPU_NONE = 0.05;
// CPU readings (src/measure.mjs, every 10 s) closer than this replace each other.
const CPU_GAP = 60e3;
// How much of the job's output file one look reads, from its end: the newest progress line is in it.
const TAIL = 64 * 1024;
// The words after the number: a short label, not a log line.
export const MAX_UNIT = 40;

// The job's time running, less any time it sat paused (as src/schedule.mjs pausedFor counts it).
const active = (l, t) => t - l.start - (l.pausedMs || 0) - (l.pausedAt ? t - l.pausedAt : 0);

// "40%", "40.5%", "1200/9000": { pct, done?, total? }, or null.
export const looksLike = w => /^\d+(\.\d+)?%$|^\d+\/\d+$/.test(w || '');
export function parse(w) {
  let m = /^(\d+(?:\.\d+)?)%$/.exec(w || '');
  if (m) return Number(m[1]) <= 100 ? { pct: Number(m[1]) } : null;
  m = /^(\d+)\/(\d+)$/.exec(w || '');
  return m ? count(m[1], m[2]) : null;
}
function count(d, n) {
  const done = Number(d), total = Number(n);
  return total >= 1 && done <= total ? { pct: (100 * done) / total, done, total } : null;
}

// Progress lines in output, newest last in the list. Each shape is one only a
// progress display prints: a bare "40%" or "12/300" mid-line is a coverage
// figure or a date as often as it's progress, so those don't count.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const SHAPES = [
  // tqdm and bars like it: " 40%|████      | 400/1000 [00:10<00:15, 40.00it/s]"
  [/(\d{1,3}(?:\.\d+)?)%\|/, m => ({ pct: Number(m[1]) })],
  // cmake and make: "[ 40%] Building CXX object ..."; pytest: "tests/test_a.py ....   [ 40%]"
  [/^\[\s*(\d{1,3})%\]|\[\s*(\d{1,3})%\]$/, m => ({ pct: Number(m[1] ?? m[2]) })],
  // ninja and other counters: "[12/300] Compiling ...", "(3/10) Fetching ..."
  [/^[[(]\s*(\d+)\s*\/\s*(\d+)\s*[\])]/, m => count(m[1], m[2])],
  // A script's own: "1200/9000 flops solved", "Progress: 40%", "40% done"
  [/^(\d+)\s*\/\s*(\d+)\s+[a-z]/i, m => count(m[1], m[2])],
  [/\bprogress\b\W{0,3}(\d{1,3}(?:\.\d+)?)%|(\d{1,3}(?:\.\d+)?)%\s+(?:done|complete|completed|finished)\b/i, m => ({ pct: Number(m[1] ?? m[2]) })],
];
// The newest progress line in a stretch of output, or null. dibs's own lines (dibs: ...) are skipped.
export function shownIn(text) {
  const lines = text.split(/\r\n|\r|\n/);
  for (let i = lines.length - 1, n = 0; i >= 0 && n < 400; i--, n++) {
    const line = lines[i].replace(ANSI, '').trim();
    if (!line || line.startsWith('dibs: ')) continue;
    for (const [re, make] of SHAPES) {
      const m = re.exec(line);
      const p = m && make(m);
      if (p && p.pct >= 0 && p.pct <= 100) return p;
    }
  }
  return null;
}

// Put a reading on the lease. src: 'job' (dibs progress) or 'output' (its output).
// A lower number than the last means the job started a new stretch (a second
// phase counting from 0): its rate starts over from there. So does a change of
// source, whose numbers needn't be on the same scale.
export function note(l, p, t, src) {
  const a = Math.max(0, active(l, t));
  const was = l.progress;
  let seen = Array.isArray(was?.seen) && was.src === src ? was.seen : [[0, 0]];
  if (was?.src === src && p.pct < was.pct) seen = [];
  const last = seen[seen.length - 1];
  if (!last || p.pct !== last[1]) {
    const before = seen[seen.length - 2];
    if (before && seen.length > 2 && a - before[0] < SAMPLE_GAP) seen[seen.length - 1] = [a, p.pct];
    else seen.push([a, p.pct]);
    while (seen.length > KEEP) seen.splice(1, 1);
  }
  // A count's label carries over to the next count without one: 1300/9000 is still "flops solved".
  const unit = p.unit || (p.total != null && was?.src === src && was.total != null ? was.unit : null);
  l.progress = { pct: p.pct, ...(p.total != null && { done: p.done, total: p.total }), ...(unit && { unit }), src, at: t, seen };
}

// A CPU reading for the lease, as src/measure.mjs adds up l.cpuMs: [active ms, cpu ms],
// thinned like progress readings, so the rate it gets now can be set against its earlier one.
export function noteCpu(l, t) {
  const a = Math.max(0, active(l, t));
  const seen = Array.isArray(l.cpuSeen) ? l.cpuSeen : (l.cpuSeen = []);
  const before = seen[seen.length - 2];
  if (before && a - before[0] < CPU_GAP) seen[seen.length - 1] = [a, l.cpuMs || 0];
  else seen.push([a, l.cpuMs || 0]);
  while (seen.length > KEEP) seen.splice(1, 1);
}

// The cores a lease has had over its last `back` of running, or null without readings reaching that far.
function cpuRate(l, back) {
  const seen = Array.isArray(l.cpuSeen) ? l.cpuSeen : [];
  const last = seen[seen.length - 1];
  if (!last) return null;
  let ref = null;
  for (const x of seen) if (x[0] <= last[0] - back) ref = x;
  return ref && last[0] > ref[0] ? (last[1] - ref[1]) / (last[0] - ref[0]) : null;
}

// What the command's own past runs got of the CPU: { rate (cores: the middle run's CPU
// time over its run time), cpuMs (the middle run's CPU time) }, once LONG_RUNS of them
// that finished were measured. Its own runs, never its resource's: a test suite and a
// one-file test share a resource and nothing else.
export function usualCpu(hist, key) {
  const runs = runsOf(hist || [], key).filter(h => !h.failed && h.cpuMs > 0 && h.dur > 0).slice(-10);
  return runs.length >= LONG_RUNS ? { rate: middle(runs.map(h => h.cpuMs / h.dur)), cpuMs: middle(runs.map(h => h.cpuMs)) } : null;
}

// Time left by work, not clock: the CPU its own runs usually take, less what it has had,
// at the rate it gets now. A job the machine starves of CPU reads longer, where its clock
// time alone would read "under a minute left". null without measured history or readings.
export function cpuLeft(l, hist, t = now()) {
  if (l?.kind !== 'run' || l.cpuMs == null) return null;
  const uc = usualCpu(hist, l.key);
  if (!uc) return null;
  const rate = cpuRate(l, RATE_WINDOW) ?? cpuRate(l, 2 * MIN);
  return rate > CPU_NONE ? Math.max(uc.cpuMs - l.cpuMs, 0) / rate : null;
}

// The newest reading at least `back` before `at`, else the first.
function before(seen, at, back) {
  let ref = seen[0];
  for (const x of seen) if (x[0] <= at - back) ref = x;
  return ref;
}
const middle = xs => { if (!xs.length) return 0; const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };

// What a lease's progress says now, or null when its job never reported:
// { pct, done, total, unit, src, quiet (since it last moved), left (null when
// there's no rate yet), slow? }. left is the larger of two readings: the rate
// when it last moved, less the time since, and the rate counting the time
// since as spent, so a job that stopped moving reads longer and longer.
export function progressOf(l, t = now()) {
  const p = l?.progress;
  if (!p || typeof p.pct !== 'number' || !Array.isArray(p.seen) || !p.seen.length || l.kind === 'hold') return null;
  const a = active(l, t), seen = p.seen, last = seen[seen.length - 1];
  const out = { pct: p.pct, ...(p.total != null && { done: p.done, total: p.total }), ...(p.unit && { unit: p.unit }), src: p.src, quiet: Math.max(0, a - last[0]), left: null };
  if (p.pct >= 100) return { ...out, left: 0 };
  let ref = before(seen, last[0], RATE_WINDOW);
  if (ref === last || last[1] <= ref[1]) ref = seen[0];
  const moved = last[1] - ref[1];
  if (moved <= 0 || last[0] <= ref[0]) return out;
  const togo = 100 - p.pct;
  out.left = Math.max(togo / (moved / (last[0] - ref[0])) - out.quiet, togo / (moved / Math.max(a - ref[0], 1)));
  return out;
}

// The usual run time of a lease's command: the middle of its last ten runs that
// finished, once it has LONG_RUNS of them. Same key as the forecasts (resource and command words).
export function usualRun(hist, key) {
  const d = runsOf(hist || [], key).filter(h => !h.failed).slice(-10).map(h => h.dur);
  return d.length >= LONG_RUNS ? middle(d) : null;
}

// Whether a running job is far off its own pace, or null. { ran, pct?, stalled
// (no progress for `quiet`), share (its rate now as a share of before), times
// and usual (it has run `times` its usual time), cpu and usualCpu (the cores it
// gets now, and its own runs usually got; starved when it gets some, else it
// looks stuck) }. Needs real history and a big gap: a job is only slow against
// its own earlier rate over SLOW_WINDOW and STEPS of its reports, or against
// at least LONG_RUNS finished runs of the same command.
export function slowness(l, hist, t = now()) {
  if (l?.kind !== 'run' || !l.start) return null;
  const a = active(l, t);
  const out = { ran: a };
  const p = l.progress;
  if (p && Array.isArray(p.seen) && p.seen.length && p.pct < 100) {
    const seen = p.seen, first = seen[0], last = seen[seen.length - 1];
    const steps = seen.slice(1).map((x, i) => x[0] - seen[i][0]);
    const window = Math.max(SLOW_WINDOW, STEPS * middle(steps));
    const ref = before(seen, a, window);
    const earlier = ref[0] - first[0] >= window && ref[1] > first[1] ? (ref[1] - first[1]) / (ref[0] - first[0]) : null;
    const recent = a - ref[0] >= window ? (last[1] - ref[1]) / (a - ref[0]) : null;
    if (earlier && recent != null && recent * SLOW_RATIO < earlier) {
      out.pct = p.pct;
      if (recent <= 0) { out.stalled = true; out.quiet = a - last[0]; } else out.share = recent / earlier;
    }
  }
  const usual = usualRun(hist, l.key);
  if (usual && a >= LONG_TIMES * usual && a - usual >= LONG_OVER) Object.assign(out, { times: a / usual, usual });
  // Starved or stuck: getting a fraction of the CPU its own runs usually get, over SLOW_WINDOW.
  const uc = usualCpu(hist, l.key);
  const got = uc && uc.rate >= CPU_FLOOR ? cpuRate(l, SLOW_WINDOW) : null;
  if (got != null && got * SLOW_RATIO < uc.rate) Object.assign(out, { cpu: got, usualCpu: uc.rate, starved: got >= CPU_NONE });
  return out.stalled || out.share || out.times || out.cpu != null ? out : null;
}

// The job's output file, when its output goes to one: a function that returns
// a new progress reading from what the job has written since the last look,
// or null. Returns null outright when the output goes to a terminal or a pipe,
// and on Windows. Call it before the job starts, so dibs's lines before that
// aren't read as the job's.
export function outputWatch() {
  if (process.platform === 'win32') return null;
  let fd = null, st;
  for (const n of [1, 2]) {
    try { st = fs.fstatSync(n); } catch { continue; }
    if (st.isFile()) { fd = n; break; }
  }
  if (fd == null) return null;
  let from = st.size, file, last = null, off = false;
  return () => {
    if (off) return null;
    if (file === undefined) file = pathOf(fd, st);
    if (!file) { off = true; return null; }
    let size;
    try { size = fs.fstatSync(fd).size; } catch { off = true; return null; }
    if (size < from) from = 0;   // emptied and written again
    if (size === from) return null;
    const start = Math.max(from, size - TAIL);
    let text;
    try {
      const h = fs.openSync(file, 'r');
      try { const buf = Buffer.alloc(size - start); fs.readSync(h, buf, 0, buf.length, start); text = buf.toString('utf8'); } finally { fs.closeSync(h); }
    } catch { off = true; return null; }
    from = size;
    const p = shownIn(text);
    if (!p || (last && p.pct === last.pct)) return null;
    return (last = p);
  };
}

// Where an open file descriptor points, checked against what it is: Linux says
// in /proc, macOS through lsof (about 20 ms, once per job). null if neither can.
function pathOf(fd, st) {
  let p = null;
  try {
    if (process.platform === 'linux') p = fs.readlinkSync(`/proc/self/fd/${fd}`);
    else {
      const r = spawnSync('lsof', ['-a', '-p', String(process.pid), '-d', String(fd), '-Fn', '-w'], { encoding: 'utf8', timeout: 2000 });
      p = (r.stdout || '').split('\n').find(x => x.startsWith('n'))?.slice(1) || null;
    }
    const s = p && fs.statSync(p);
    return s && s.ino === st.ino && s.dev === st.dev ? p : null;
  } catch { return null; }
}
