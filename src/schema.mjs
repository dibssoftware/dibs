// The documented --json layout (docs/json.md): one shape for a job wherever an
// agent reads one, so it never has to guess which key holds what. Every output
// that follows it says schema: SCHEMA. Old keys (held, waiting, res, who,
// purpose...) stay beside these for the readers that already use them.
import { short } from './files.mjs';
import { remaining, pausedFor, verdict } from './schedule.mjs';
import { waitReason } from './board.mjs';
import { pauseLabel } from './preempt.mjs';
import { described, declared } from './declare.mjs';
import { now, SCHEMA } from './util.mjs';

export { SCHEMA };

const words = (x, cfg) => (cfg ? described(x, cfg) : declared(x) ? x.purpose.trim() : null);
// Every job has every key, null when it doesn't apply, so a reader can count on each one.
const job = (x, cfg, state, more) => ({
  id: x.id, state, kind: x.kind || x.type || 'run',
  resource: (x.res || []).map(r => short(r)).join(','), resources: x.res || [],
  agent: x.who ?? null, label: x.label || null,
  what: words(x, cfg), declared: declared(x),
  cmd: x.cmd ? String(x.cmd) : null, priority: x.prio || 'normal', mine: false,
  place: null, queuedAt: null, startedAt: null, endedAt: null, waitedMs: null, ranMs: null, exitCode: null,
  expectStartAt: null, expectEndAt: null, blockedBy: null, blocked: null, keptUntil: null, paused: null, by: null,
  ...more,
});

// A lease (running or paused) or a waiter, as it is now.
// order: the waiters by rank, for place; fc: forecast start times; mine(x): whether it's the caller's.
export function jobOf(x, { s, cfg, hist, t = now(), order = [], fc = null, mine = null } = {}) {
  const own = mine ? !!mine(x) : false;
  if (s.queue.includes(x)) {
    const v = x.pid ? verdict(s, x, cfg, hist, t) : null;
    return job(x, cfg, 'waiting', { mine: own, place: x.pid ? order.filter(q => q.pid).indexOf(x) + 1 || null : null, queuedAt: x.enq, waitedMs: Math.max(0, t - x.enq),
      expectStartAt: (x.pid && fc?.get(x.id)) || null, blockedBy: v && !v.ok ? v.rule : null, blocked: v ? waitReason(v) : null,
      // A place kept after a wait gave up (exit 75): the same command picks it up until then.
      keptUntil: x.pid ? null : x.keepUntil || null });
  }
  const left = remaining(x, hist, t);
  return job(x, cfg, x.pausedAt ? 'paused' : 'running', { mine: own, queuedAt: x.start - (x.waited || 0), startedAt: x.start, waitedMs: x.waited || 0,
    ranMs: Math.max(0, t - x.start - pausedFor(x, t)), expectEndAt: x.kind === 'hold' ? x.expires : left == null ? null : t + left,
    paused: x.pausedAt ? pauseLabel(x) : null, by: x.owner?.by || x.stopBy || null });
}

// Every job on this machine now: running and paused first, then waiters in queue order.
export function jobsOf(s, ctx) {
  return [...s.leases, ...ctx.order].map(x => jobOf(x, ctx));
}

// Jobs that ended, from the event log's end events (src/events.mjs), oldest first.
export function doneJobs(events, since, mine = null) {
  return events.filter(e => e.kind === 'end' && e.at >= since).map(e => job(e, null, 'done', { kind: e.type || 'run', mine: mine ? !!mine(e) : false,
    queuedAt: e.at - e.ms - (e.waited || 0), startedAt: e.at - e.ms, endedAt: e.at, waitedMs: e.waited ?? null,
    ranMs: Math.max(0, e.ms - (e.paused || 0)), exitCode: e.code ?? null }));
}

// What a run's end says as one JSON line, beside its sentence (src/commands.mjs endLine).
// ranMs is null when the command never started (127).
export function endJson(lease, code, ranMs) {
  const t = now();
  return { schema: SCHEMA, kind: 'end', started: ranMs != null, job: job(lease, null, 'done', { mine: true, queuedAt: lease.start - (lease.waited || 0),
    startedAt: ranMs == null ? null : t - ranMs, endedAt: t, waitedMs: lease.waited || 0, ranMs, exitCode: code }) };
}
