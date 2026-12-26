// Idle agents pick up work items. An agent listening (dibs listen) with no progress task open,
// no item claimed and no dibs job running or waiting has nothing on; when an item it could claim
// is waiting, dibs offers it: a notice from dibs (never the person or another agent) that wakes
// its listener with the item, its goal and the lines to claim it or give it back.
//
// Only within a project: an item goes to agents that said they're on the project of whoever made
// it (dibs project, src/talk.mjs), so an agent on another product is never pulled off it, and an
// agent on no project is offered nothing. Off until the person (or an agent, on the record)
// turns it on: dibs work pickup on. An item made with --no-pickup is never offered.
//
// Each listener looks for its own agent (src/talk.mjs listen), and the resident helper for the ones Claude
// Code wakes by itself (offerIdle). The offer is written under the items' lock, so one item is never offered twice at once.
import { loadConfig } from './config.mjs';
import { peek } from './state.mjs';
import { notify, threadOf } from './talk.mjs';
import { locked, load, blockedWhy, fromName, liveOffer, OFFER_FOR, OPEN, TAKEN } from './handoffs.mjs';
import { read as readPosts, tasks } from './progress.mjs';
import { filesTaken, liveLeases } from './work.mjs';
import { sessionFiles } from './proc.mjs';
import { now } from './util.mjs';

const MAIN = 'main';
// Progress posts this old can't be an open task any more (progress.mjs lets them go well before).
const POSTS_FOR = 864e5;
// The names an item was offered to, newest last: it goes to someone new before anyone twice.
const OFFERED_KEEP = 20;

export const pickupOn = (cfg = null) => { try { return (cfg || loadConfig()).pickup === true; } catch { return false; } };

// Whether this record (a progress task, a lease, a taker) is the thread's agent's.
const ofThread = th => x => (th.session && (x.session || x.sessionId)
  ? (x.session || x.sessionId) === th.session && (x.agentId || MAIN) === th.agentId
  : x.who === th.who || x.name === th.name);

// The listener's look for its agent: when it has nothing on and an item it could claim is
// waiting, offer it the oldest one (one addressed to it first). Returns whether it offered one.
// The item's goal and context are its maker's words: their lines are indented, so none reads as a
// message of its own ("Message from the person: ...") to the agent offered it.
// For the agents of these sessions that sit idle. Asked every few seconds in the process that answers the guard
// hook, so it stops at one small read while no item is waiting.
export function offerIdle(sessions, t = now()) {
  if (!sessions.length || !pickupOn() || !load().handoffs.some(x => x.state === OPEN && x.pickup !== false && !liveOffer(x, t))) return;
  const idle = new Set(sessionFiles().filter(f => f.status === 'idle').map(f => f.sessionId));
  for (const s of sessions) if (idle.has(s)) offer({ key: `${s}|${MAIN}` }, t);
}
const under = text => String(text).replace(/\r\n?|[\n\u2028\u2029]/g, '\n  ');
export function offer(listener, t = now()) {
  if (!pickupOn()) return false;
  const th = threadOf(listener.key);
  if (!th?.project) return false;
  const mine = ofThread(th);
  if (tasks(readPosts({ since: t - POSTS_FOR }), t).some(k => (k.state === 'doing' || k.state === 'blocked') && mine(k))) return false;
  const st = peek();
  if ([...(st.leases || []), ...(st.queue || []).filter(q => q.pid)].some(mine)) return false;
  const fits = (s, x) => x.state === OPEN && x.pickup !== false && x.project === th.project && (!x.to || x.to === th.name)
    && x.from?.name !== th.name && !(x.offered || []).includes(th.name) && !liveOffer(x, t) && !blockedWhy(s, x);
  const busy = s => s.handoffs.some(x => (x.state === TAKEN && x.taker && mine(x.taker)) || liveOffer(x, t)?.key === th.key);
  // A look without the lock first: most of the time there's nothing to offer.
  const first = load();
  if (busy(first) || !first.handoffs.some(x => fits(first, x))) return false;
  const live = liveLeases();
  const me = { name: th.name, who: th.who };
  const x = locked(s => {
    if (busy(s)) return null;
    const pick = s.handoffs.filter(y => fits(s, y) && !filesTaken(s, y, me, live))
      .sort((a, b) => Number(b.to === th.name) - Number(a.to === th.name) || a.id - b.id)[0];
    if (!pick) return null;
    pick.offer = { to: th.name, key: th.key, at: t };
    pick.offered = [...(pick.offered || []).filter(n => n !== th.name), th.name].slice(-OFFERED_KEEP);
    return { ...pick };
  });
  if (!x) return false;
  const id = `w${x.id}`;
  return notify({ sessionId: th.session, agentId: th.agentId, who: th.who }, `offer:${id}:${t}`,
    `${id} "${x.title}"${x.to ? ', for you' : ''}, from ${fromName(x)}, in ${x.project}.${x.goal ? ` Done when: ${under(x.goal)}` : ''}`
    + `${x.context ? `\n  ${under(x.context)}` : ''}${x.paths?.length ? `\nFiles: ${x.paths.join(', ')}` : ''}\n`
    + `Claim it: dibs work claim ${id}. Post as you go: dibs progress "..." --task ${id}. Close it: dibs work done ${id} "what you did". `
    + `If you claim it and can't finish: dibs work back ${id} "why".\n`
    + `Not for you? Leave it: in ${OFFER_FOR / 6e4} minutes it's offered to another idle agent on ${x.project}.`, { offer: true });
}
