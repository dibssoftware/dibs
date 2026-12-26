// Messages that push themselves into an agent. A message used to reach an idle agent only if it had
// left dibs listen running, and every agent was held back at the end of a turn to start one: a turn
// of its own each time, and deaf when it forgot. Now Claude Code keeps bin/dibs-ear waiting for each
// session (a hook with asyncRewake), and the resident helper (src/guardd.mjs) answers it the moment
// something is queued for that session's main agent: 40 to 90 ms from the message to the model on
// 2026-12-25, against 1.7 s for a listener and never for an agent without one.
//
// A working agent gets its messages from the guard hook with its next tool call, as before, or from an
// ear still open from its last turn, whichever comes first: both take them under the same lock.
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './config.mjs';
import { makeAlive, pstart } from './proc.mjs';
import { claudeOf } from './wake.mjs';

// Who has something waiting, by session: rewritten with every change to the messages, gone when nothing is
// (src/talk.mjs save()).
const INBOX = path.join(HOME, 'inbox.json');
// Who can be reached this way: { by: { pid, start }, on: { <session>: { pid, start, at, open } } }.
// by is the helper that answers: with it gone, nobody is.
export const EARS = path.join(HOME, 'ears.json');
// A change to it is told by fs.watch in about 10 ms. This is for one it missed.
const LOOK = 2000;
// Claude Code stops waking after 8 quick wakes in a row with no tool call between them, and the message
// would be lost with the wake. An ear open this long isn't quick, so past a few it's held until then.
const QUICK = 3500, QUICK_MAX = 5;
// A session's own file can lag its first hook by a moment.
const FILE_WAIT = 5000;
const AGAIN = 20, AGAIN_MOST = 2000, BUSY_LOOK = 500;
const KEPT = 400;

const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
// Whether Claude Code says the session is in a turn now.
const working = session => claudeOf(session)?.status === 'busy';
const runs = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const home = session => { const c = claudeOf(session); return c && { pid: c.pid, start: pstart(c.pid), old: !c.ok }; };

// Sessions a message reaches at once, for dibs tell, the board and the screens: session -> { pid, start, at, open }.
export function ears() {
  const e = read(EARS);
  if (!e?.by || !e.on) return new Map();
  const list = Object.entries(e.on), up = makeAlive([e.by.pid, ...list.map(([, x]) => x.pid)]);
  return up(e.by.pid, e.by.start) ? new Map(list.filter(([, x]) => up(x.pid, x.start))) : new Map();
}

// The helper's half. take(session): what's queued for its main agent, handed over: { text, undo } or null.
export function earServer({ take, log = () => {}, clock = Date.now, homeOf = home, busy = working, file = EARS, inbox = INBOX, ended = () => {} }) {
  const open = new Map();        // session -> { end, at, pid, start }
  // A second ear per session. The first goes with the message it's woken with, and the next one comes only
  // when that turn ends: a turn the person interrupts, or that fails, never ends that way (no Stop hook), and
  // the agent would be deaf from then on.
  const spare = new Map();
  const known = {};              // what goes in ears.json
  const record = new Map();      // session -> its transcript, for ended()
  const owed = new Map();        // session -> what ended() still has to look at
  const quick = new Map();       // session -> quick wakes in a row
  const by = { pid: process.pid, start: pstart(process.pid) };
  let saved = '';
  function save() {
    const on = Object.fromEntries(Object.entries(known).slice(-KEPT)), text = JSON.stringify({ by, on });
    if (text === saved) return;
    try { fs.writeFileSync(`${file}.${process.pid}`, text, { mode: 0o600 }); fs.renameSync(`${file}.${process.pid}`, file); saved = text; } catch (e) { log(`ears: ${e.message}`); }
  }
  save();

  function wake(session) {
    const e = open.get(session);
    if (!e || e.held) return;
    // Its Claude Code is gone: nobody to wake. What's queued waits for the session to come back.
    if (!runs(e.pid)) return letGo(session);
    // The last ear isn't spent on an agent in the middle of a turn: the guard hook hands messages over at its next
    // step, and if the turn is cut short instead, this is what still reaches it.
    if (!spare.has(session) && busy(session)) { e.held = setTimeout(() => { e.held = null; if (listed(session)) wake(session); }, BUSY_LOOK); return; }
    const n = clock() - e.at < QUICK ? (quick.get(session) || 0) + 1 : 0;
    if (n > QUICK_MAX) {
      e.held = setTimeout(() => { e.held = null; wake(session); }, e.at + QUICK - clock());
      return;
    }
    let got = null;
    // Something else is changing the messages: again in a moment, then less often. Never waited for here, since
    // this process answers the guard hook for every tool call.
    try { got = take(session); e.again = 0; } catch (x) {
      e.again = Math.min((e.again || AGAIN / 2) * 2, AGAIN_MOST);
      if (e.again === AGAIN_MOST) log(`ears: ${x.message}`);
      e.held = setTimeout(() => { e.held = null; wake(session); }, e.again);
      return;
    }
    if (!got) return;
    quick.set(session, n);
    open.delete(session);
    known[session].open = false;
    // Nobody took it: back in the queue for the next look.
    if (!e.end(`wake\n${got.text}`)) got.undo();
    next(session);
    save();
  }
  // Its Claude Code is gone. Claude Code takes a message from an ear or a hook and may be closing by then, so
  // ended(session, transcript, at) looks at whether the agent ever had what was handed over last.
  function over(session) {
    if (known[session]) owed.set(session, { transcript: record.get(session) || null, at: clock(), tries: 5 });
    delete known[session];
    record.delete(session);
    settle();
  }
  // Again on the next look when the messages were in use just then.
  function settle() {
    for (const [session, o] of owed) {
      try { ended(session, o.transcript, o.at); owed.delete(session); }
      catch (e) { log(`ears: ${e.message}`); if (!--o.tries) owed.delete(session); }
    }
  }
  // The ears of a Claude Code that ended. One of a newer Claude Code in the same session (claude --continue) stays.
  function letGo(session) {
    const e = open.get(session), s = spare.get(session);
    open.delete(session);
    over(session);
    clearTimeout(e.held);
    e.end('done');
    if (s && runs(s.pid)) next(session); else if (s) { spare.delete(session); s.end('done'); }
  }
  const listed = session => !!(read(inbox) || {})[session];
  // The spare ear takes the place of one that's gone.
  function next(session) {
    const e = spare.get(session);
    if (!e) return;
    spare.delete(session);
    open.set(session, e);
    known[session] = { pid: e.pid, start: e.start, at: e.at, open: true };
  }
  // Only the sessions the inbox lists, and only when it changed: this runs in the process that answers the
  // guard hook for every tool call, and reading all of messages.json for each idle agent held those up.
  let soon = null, seen = null;
  const look = () => {
    soon ??= setTimeout(() => {
      soon = null;
      let is = 'none', list = {};
      try { const st = fs.statSync(inbox); is = `${st.ino} ${st.mtimeMs} ${st.size}`; } catch {}
      if (is === seen) return;
      if (is !== 'none') { list = read(inbox); if (!list) return; }
      seen = is;
      for (const s of Object.keys(list)) if (open.has(s)) wake(s);
    }, 2);
  };
  let watcher = null;
  try { watcher = fs.watch(path.dirname(inbox), (ev, name) => { if (open.size && (!name || name === path.basename(inbox))) look(); }); } catch {}
  // Also where a session that ended lets go of its ear.
  const timer = setInterval(() => {
    settle();
    for (const [s, k] of Object.entries(known)) if (!open.has(s) && !runs(k.pid)) { over(s); save(); }
    if (!open.size) return;
    const up = makeAlive([...open.values()].map(e => e.pid));
    for (const [s, e] of open) if (!up(e.pid, e.start)) letGo(s);
    save();
    look();
  }, LOOK);
  timer.unref?.();

  // An ear that went by itself (its session ended, curl was killed).
  function gone(session, e) {
    if (spare.get(session) === e) return void spare.delete(session);
    if (open.get(session) !== e) return;
    open.delete(session);
    known[session].open = false;
    clearTimeout(e.held);
    next(session);
    save();
    if (open.has(session) && listed(session)) wake(session);
  }

  return {
    // One waiting dibs-ear. end(text) answers it, and is false when it's gone. Returns what to call when it goes.
    async add(input, end) {
      const session = input?.session_id;
      // A subagent ends with its task, so only a main agent waits.
      if (typeof session !== 'string' || !session || input.agent_id) return void end('done');
      let at = homeOf(session);
      for (const t = clock(); !at && clock() - t < FILE_WAIT;) { await new Promise(r => setTimeout(r, 100)); at = homeOf(session); }
      if (!at || at.old || spare.has(session)) return void end('done');
      // The same session in a Claude Code started since: its ears are the ones that count.
      if (open.has(session) && open.get(session).pid !== at.pid) letGo(session);
      else if (known[session] && known[session].pid !== at.pid) over(session);
      if (typeof input.transcript_path === 'string') record.set(session, input.transcript_path);
      if (open.has(session)) {
        const e = { end, at: clock(), pid: at.pid, start: at.start };
        spare.set(session, e);
        return () => gone(session, e);
      }
      // The same Claude Code moved on to another session (/clear, /resume): the old one's ear goes.
      for (const [s, e] of open) if (e.pid === at.pid) { open.delete(s); known[s].open = false; clearTimeout(e.held); e.end('done'); spare.get(s)?.end('done'); spare.delete(s); }
      const e = { end, at: clock(), pid: at.pid, start: at.start };
      open.set(session, e);
      delete known[session];
      known[session] = { pid: at.pid, start: at.start, at: e.at, open: true };
      save();
      if (listed(session)) wake(session);
      return () => gone(session, e);
    },
    look,
    get size() { return open.size; },
    sessions: () => [...open.keys()],
    close() { clearInterval(timer); clearTimeout(soon); watcher?.close(); for (const e of [...open.values(), ...spare.values()]) { clearTimeout(e.held); e.end('wait'); } open.clear(); spare.clear(); },
  };
}
