// dibs run --after <job>: a job that waits for another to end before it gets
// in line, so "run the flop test after the drift test" can be said. It waits
// outside the line, in state.afters, shown on the board as "after #N". That
// wait counts against no limit (not --max-wait, not dibs's own): its turn in
// line, once the other job ends, gets the whole limit. Its id is the one it
// keeps in line and on its lease, so a third job can come --after it.
//
// It never runs silently past what it waited on: a job it waited on that never
// ran (it left the line, or its dibs died first), or with --after-ok one that
// failed, ends this one too with exit 75, nothing run. Its caller dying leaves
// its entry for the next state read to reap (src/state.mjs), like any waiter.
import { withState } from './state.mjs';
import { identity, isMine, pstart, tag } from './proc.mjs';
import { readEvents, event } from './events.mjs';
import { short } from './files.mjs';
import { dur, die, say, sleep, now, SIGNALS, signalExit } from './util.mjs';

const POLL = 1500;   // a job's end is a human-scale event: a second and a half late costs nothing

// Every job on the board now: leases, waiters and other --after waits.
const live = s => [...s.leases, ...s.queue.filter(q => q.pid), ...(s.afters || [])];

// What `--after <what>` names: a job by its number (42 or #42), an agent by name (everything it
// holds and waits for now; web-app:test for one resource), or the words a job was run with (-m).
// Several jobs by words: the caller's own, if that's one.
function find(s, what, me) {
  const n = /^#?(\d+)$/.exec(what);
  if (n) {
    const id = Number(n[1]);
    return live(s).some(x => x.id === id) ? { ids: [id] } : { past: id };
  }
  const [who, res] = what.split(':');
  const named = live(s).filter(x => (x.agent === who || x.who === who) && (!res || x.res.includes(res)));
  if (named.length) return { ids: named.map(x => x.id) };
  const low = what.toLowerCase();
  const said = live(s).filter(x => x.purpose && x.purpose.toLowerCase().includes(low) && x.pid !== process.pid);
  const own = said.filter(x => isMine(x, me));
  const hits = own.length === 1 ? own : said;
  if (hits.length === 1) return { ids: [hits[0].id] };
  return hits.length ? { many: hits } : { none: true };
}

// How each job ended, by the event log: { code, hold } once it ran, null when it never did.
// known: the ids the log has any record of, run or not.
function endings(ids) {
  const out = new Map(ids.map(id => [id, null]));
  const known = new Set();
  for (const e of readEvents()) {
    if (!out.has(e.id) || !['end', 'left', 'start'].includes(e.kind)) continue;
    known.add(e.id);
    if (e.kind === 'end') out.set(e.id, { code: e.code, hold: e.type === 'hold' });
  }
  out.known = known;
  return out;
}
const okEnd = e => e.code === 0 || (e.code == null && e.hold);
const howEnded = (id, e) => (!e ? `#${id} never ran (it left the line, or its dibs ended before its turn)`
  : e.code == null ? (e.hold ? `#${id} ended (a hold, given back)` : `#${id} ended without an exit code (it was killed)`)
  : e.code === 0 ? `#${id} passed (exit 0)` : `#${id} failed (exit ${e.code})`);

// Waits until every job it's after has ended, then returns the id its place in line takes
// (o.afterId, src/acquire.mjs), or exits 75 (it can't follow them) or 1 (nothing matched).
export async function afterJob(o) {
  const me = identity(o);
  const what = String(o.after);
  const found = withState(s => {
    const f = find(s, what, me);
    if (!f.ids) return f;
    const x = { id: ++s.seq, after: f.ids, ...(o.afterOk && { ok: true }), res: [...new Set(o.res)], who: me.who, agent: me.agent, label: me.label, spid: me.spid,
      purpose: o.purpose || '', cmd: (o.cmd || []).join(' ').slice(0, 200), kind: o.cmd ? 'run' : 'hold', pid: process.pid, pstart: pstart(process.pid), enq: now(),
      cwd: process.cwd(), sessionId: process.env.CLAUDE_CODE_SESSION_ID, agentId: o.agentId,
      deps: live(s).filter(d => f.ids.includes(d.id)).map(d => ({ id: d.id, who: tag(d), res: d.res.map(r => short(r)), purpose: d.purpose || '' })) };
    (s.afters ||= []).push(x);
    return { mine: x };
  });
  if (found.many) die(`"${what}" matches ${found.many.length} jobs: ${found.many.map(x => `#${x.id} (${tag(x)}, "${x.purpose}")`).join(', ')}. Say which: --after #<id>. Your command did NOT run.`, 2);
  if (found.none) die(`nothing on the board is "${what}": no job number, agent or -m words match. Your command did NOT run (exit 1). The numbers: dibs --detail, or dibs mine for yours`, 1);
  if (found.past) return settle([found.past], o, null);
  const x = found.mine;
  const leave = (why, code, text) => {
    withState(s => { if (s.afters) s.afters = s.afters.filter(a => a.id !== x.id); });
    event({ kind: 'left', id: x.id, res: x.res, who: x.who, type: 'after', ms: now() - x.enq, why });
    die(text, code);
  };
  const bail = sig => { try { leave(sig, signalExit(sig), `stopped by ${sig} while waiting for ${x.after.map(id => `#${id}`).join(', ')}. Nothing ran.`); } catch { process.exit(signalExit(sig)); } };
  for (const sig of SIGNALS) process.on(sig, bail);
  const deps = x.deps.map(d => `#${d.id} (${d.who}, ${d.res.join(',')}${d.purpose ? `, "${d.purpose}"` : ''})`).join(', ');
  say(`#${x.id} waits for ${deps} to end${o.afterOk ? ', and runs only if it succeeds' : ''}, then joins the line. This wait counts against no time limit. Waiting is normal: don't run it again.`);
  const t0 = now();
  for (;;) {
    const r = withState(s => {
      if (!(s.afters || []).some(a => a.id === x.id)) return { gone: true };
      const ids = new Set(live(s).map(l => l.id));
      return { left: x.after.filter(id => ids.has(id)) };
    });
    if (r.gone) { for (const sig of SIGNALS) process.removeListener(sig, bail); die(`#${x.id} was taken off the board while it waited. Your command did NOT run (exit 75).`, 75); }
    if (!r.left.length) break;
    await sleep(POLL);
  }
  for (const sig of SIGNALS) process.removeListener(sig, bail);
  return settle(x.after, o, { x, leave, waited: now() - t0 });
}

// The jobs it waited on have ended: go on, or say why not and stop. The --after entry stays
// until acquire puts the same id in line, so nobody after it sees it vanish in between.
function settle(ids, o, w) {
  const ends = endings(ids);
  const bad = ids.find(id => !ends.get(id) || (o.afterOk && !okEnd(ends.get(id))));
  if (!w && !ids.some(id => ends.known.has(id)))
    die(`nothing on the board is #${ids[0]}, and dibs has no record of it ending. Your command did NOT run (exit 1). The numbers: dibs --detail, or dibs mine for yours`, 1);
  const how = ids.map(id => howEnded(id, ends.get(id))).join('; ');
  if (bad != null) {
    const why = !ends.get(bad) ? 'it never ran' : 'it failed';
    const text = `${how}, so this didn't join the line${o.afterOk && ends.get(bad) ? ' (--after-ok runs only after a success)' : ''}. Your command did NOT run (exit 75). Find out why #${bad} ${why === 'it failed' ? 'failed' : "didn't run"} before running both again.`;
    return w ? w.leave(why, 75, text) : die(text, 75);
  }
  say(`${how}${w ? ` after ${dur(w.waited)}` : ' already'}; joining the line.`);
  if (w) o.afterId = w.x.id;
}

// The board's rows for jobs waiting on another: what, whose, and after which.
export const aftersNow = (s, t = now()) => (s.afters || []).map(a => ({ id: a.id, res: a.res, who: a.who, agent: a.agent, label: a.label, spid: a.spid, agentId: a.agentId,
  purpose: a.purpose, after: a.after, ok: !!a.ok, waited: t - a.enq, deps: a.deps || [] }));
export const afterText = a => `after ${a.after.map(id => `#${id}`).join(', ')}${a.ok ? ', only if it succeeds' : ''}`;
// Detail board lines (dibs --detail), under the queue.
export const afterLines = (rows, you = () => '') => (rows.length ? ['', 'AFTER (each joins the line once the job it waits on ends)', ...rows.map(a =>
  `     ${a.res.join(',').padEnd(11)} ${(a.label && a.label !== a.who ? `${a.who} (${a.label})` : a.who).padEnd(28)} waited ${dur(a.waited).padStart(6)}${a.purpose ? `  "${a.purpose}"` : ''}  [${afterText(a)}]${you(a)}`)] : []);
