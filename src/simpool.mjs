// The simulator pool: a resource with `pool` settings (sim-own by default)
// hands each lease its own simulator. dibs creates the devices, names them
// dibs-pool-N, keeps them between leases, and only ever deletes those.
//
// Devices live in the state file as s.pool, so taking one is atomic with the
// lease that uses it: { name, udid, res, type, runtime, lease, who, booted,
// lastWho, lastUsed, created, keepUp, upUntil, photos }. upUntil: it stays up that long for lastWho's next job.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resCfg, machine, hardware, paths, HOME, POOL_DEFAULTS } from './config.mjs';
import { withState, peek } from './state.mjs';
import { simctl } from './simctl.mjs';
import { bytes, gb, size, dur, ms, clock, die, say, now, sleep } from './util.mjs';
import { event } from './events.mjs';
import { actor } from './owner.mjs';
// schedule.mjs imports this too; only functions cross, so the cycle is safe.
import { cpuLoad } from './schedule.mjs';

export const PREFIX = 'dibs-pool-';
const CLEAN = new Set(['other-agent', 'always', 'never']);
// Device types tried in order when none is configured: an iPhone 17-class phone.
const PREFERRED = ['iPhone-17', 'iPhone-17-Pro', 'iPhone-16', 'iPhone-16-Pro'];

const poolOf = (cfg, r) => { const p = resCfg(cfg, r).pool; return p ? { ...POOL_DEFAULTS, ...p, ...(p.erase === 'always' && { clean: 'always' }) } : null; };
const poolRes = cfg => Object.keys(cfg.resources).filter(r => cfg.resources[r].pool);
const ours = name => typeof name === 'string' && name.startsWith(PREFIX);

// Every device this DIBS_HOME created, one udid a line. Another dibs on the
// same Mac (a second DIBS_HOME, a trial install) names its devices
// dibs-pool-N too, so a pool device the state doesn't know is adopted or
// pruned only if it's in this list. The first time, the list starts as the
// devices the state already tracks.
const MADE = path.join(HOME, 'pool-made');
function madeHere() {
  try { return new Set(fs.readFileSync(MADE, 'utf8').split('\n').filter(Boolean)); } catch (e) { if (e.code !== 'ENOENT') return new Set(); }
  let pool = [];
  try { pool = JSON.parse(fs.readFileSync(paths.state, 'utf8')).pool || []; } catch {}
  const seed = pool.map(d => d.udid).filter(Boolean);
  try { fs.writeFileSync(MADE, seed.map(u => `${u}\n`).join('')); } catch {}
  return new Set(seed);
}
const noteMade = udid => { madeHere(); try { fs.appendFileSync(MADE, `${udid}\n`); } catch {} };

const ver = v => String(v).split('.').map(Number);
const newer = (a, b) => { const x = ver(a), y = ver(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
const isIOS = r => r.platform ? r.platform === 'iOS' : /^iOS /.test(r.name || '');

// The device type and runtime new devices get: what the config names, or the
// newest installed iOS runtime and an iPhone 17-class phone it supports.
export function spec(pool, ctl = simctl()) {
  const rts = ctl.runtimes().filter(r => r.isAvailable !== false && isIOS(r));
  const want = pool.runtime;
  const rt = want ? rts.find(r => [r.identifier, r.name, r.version].includes(want)) : rts.sort((a, b) => newer(b.version, a.version))[0];
  if (!rt) die(want ? `no installed iOS runtime matches "${want}". Installed: ${rts.map(r => r.name).join(', ') || 'none'}`
    : 'no iOS simulator runtime is installed (Xcode > Settings > Components)');
  const types = rt.supportedDeviceTypes || [];
  const dt = pool.deviceType
    ? types.find(t => [t.identifier, t.name].includes(pool.deviceType)) || { identifier: pool.deviceType, name: pool.deviceType }
    : PREFERRED.map(p => types.find(t => t.identifier.endsWith(`.${p}`))).find(Boolean) || types.filter(t => t.productFamily === 'iPhone').pop();
  if (!dt) die(`${rt.name} supports no iPhone device type; set pool.deviceType in the config`);
  return { runtime: rt.identifier, runtimeName: rt.name, type: dt.identifier, typeName: dt.name };
}

// The simulator a job asks for: --ios 26.5, --device "iPhone SE", else the pool's own. Agents that needed another
// iPhone or iOS version set the lent one aside and started one themselves: two starts a job, the second past every
// rule here (the MacBook, 2026-12-30). std: it's what a job that doesn't say gets.
export function wanted(o, pool, ctl = simctl()) {
  if (!o.ios && !o.device) return { ...spec(pool, ctl), std: true };
  const rts = ctl.runtimes().filter(r => r.isAvailable !== false && isIOS(r)).sort((a, b) => newer(b.version, a.version));
  const v = String(o.ios || '').replace(/^ios\s*/i, '');
  const asked = o.ios && (rts.find(r => r.version === v || r.name === `iOS ${v}`) || rts.find(r => r.version.startsWith(`${v}.`)));
  if (o.ios && !asked) die(`no iOS ${v} simulators ${process.env.DIBS_REMOTE_ON ? `on ${process.env.DIBS_REMOTE_ON}` : 'here'}. Installed: ${rts.map(r => r.name).join(', ') || 'none'}`);
  // The version the config names may be gone since an Xcode update: no reason to refuse one that's here.
  const gone = asked && pool.runtime && !rts.some(r => [r.identifier, r.name, r.version].includes(pool.runtime));
  const own = spec(gone ? { ...pool, runtime: null } : pool, ctl), rt = asked || rts.find(r => r.identifier === own.runtime);
  const types = rt.supportedDeviceTypes || [], name = String(o.device || '').toLowerCase();
  const near = types.filter(t => t.name.toLowerCase().startsWith(name));
  // "iPhone SE" is the newest of them: Apple tells those apart in brackets, "(3rd generation)" or "(M4)".
  const gen = t => Number(/\d+/.exec(t.name.slice(name.length))?.[0] || 0), same = near.every(t => t.name[name.length + 1] === '(');
  const newest = near.length === 1 || same ? [...near].sort((a, b) => gen(b) - gen(a) || a.name.length - b.name.length)[0] : null;
  const dt = o.device ? types.find(t => t.name.toLowerCase() === name) || newest : types.find(t => t.identifier === own.type) || types.find(t => t.productFamily === 'iPhone');
  if (!dt) die(`${rt.name} has ${near.length ? `${near.length} simulators whose name starts with` : 'no simulator called'} "${o.device}". It has: ${(near.length ? near : types).map(t => t.name).join(', ') || 'none'}`);
  return { runtime: rt.identifier, runtimeName: rt.name, type: dt.identifier, typeName: dt.name, std: rt.identifier === own.runtime && dt.identifier === own.type };
}
const kindOf = sp => `${sp.type}|${sp.runtime}`;

// Why a run inside another can't have the simulator it asks for, or null: it gets the outer one's.
export function otherKind(s, outer, o) {
  if (o.sim && s.leases.find(l => l.id === outer.id)?.noSim) return 'the dibs run this is inside has no simulator (--no-sim). Put --ios and --device there instead, or run this one on its own';
  const d = o.sim && (s.pool || []).find(x => x.lease === outer.id);
  return d && kindOf(d) !== o.simKind ? `the dibs run this is inside has ${d.name}, ${d.what || 'another kind'}, and this asks for ${o.sim.typeName}, ${o.sim.runtimeName}. Put --ios and --device on the outer dibs run, or run this one on its own` : null;
}

// The flags about a job's simulator, checked before it gets in line. simKind goes with its place, so that only a
// job that wants the kind of a kept one counts on it (poolBlock). A job for another machine is checked against
// what that one has, by the dibs there: this one may have no simulators at all.
export function simFlags(o, cfg, { here = !o.on && !o.anywhere, ctl } = {}) {
  const said = ['ios', 'device', 'fresh', 'photos', 'noSim'].filter(k => o[k]);
  if (!said.length) return o;
  const flag = { ios: '--ios', device: '--device', fresh: '--fresh', photos: '--photos', noSim: '--no-sim' };
  const res = o.res.find(r => resCfg(cfg, r).pool);
  if (!res) die(`${flag[said[0]]} is about the simulator dibs lends a job: it goes with sim-own, like dibs run sim-own ${flag[said[0]]}${o.ios && said[0] === 'ios' ? ` ${o.ios}` : ''} -m "..." -- <command>`);
  if (o.noSim && said.length > 1) die(`--no-sim starts no simulator, so ${flag[said.find(k => k !== 'noSim')]} has nothing to go with`);
  if (here && (o.ios || o.device)) {
    const pool = poolOf(cfg, res), s = peek();
    o.sim = wanted(o, pool, ctl || simctl());
    o.simKind = o.sim.std ? undefined : kindOf(o.sim);
    if (o.simKind && choose(s, res, { kind: o.simKind, max: pool.max }).none) die(noKind(s, res, o.sim, pool.max));
  }
  return o;
}
// The same flags on their way to a run started for somebody: scheduled (src/later.mjs) or from another machine (src/worker.mjs).
export const simAsk = o => { const a = Object.fromEntries(['ios', 'device', 'fresh', 'photos', 'noSim'].filter(k => o[k]).map(k => [k, o[k]])); return Object.keys(a).length ? a : null; };
export function simArgs(a) {
  const args = [];
  for (const [k, f] of [['ios', '--ios'], ['device', '--device']]) if (a?.[k] && typeof a[k] === 'string') args.push(f, a[k]);
  for (const [k, f] of [['fresh', '--fresh'], ['photos', '--photos'], ['noSim', '--no-sim']]) if (a?.[k] === true) args.push(f);
  return args;
}

// A pool simulator's kind in words: "iPhone 17, iOS 26.5". One from before dibs noted it has only the ids.
const words = d => d.what || `${String(d.type).split('.').pop().replace(/-/g, ' ')}, ${String(d.runtime).split('.').pop().replace('-', ' ').replace(/-/g, '.')}`;
const iosOf = d => (String(d.runtime).match(/\d+/g) || []).slice(-3).join('.');

// Which simulator a job gets: dev, one nobody has; make, a new one, while there are fewer than max; busy, those it
// could have and has to wait for; none, when there's none of its kind and there won't be. kind: what it asked for.
// own: the kind a job gets that asks for nothing, when it's known (the line doesn't ask simctl); a job like that
// takes any other once there can be no more of its own, as after an iOS update.
// The last place stays free for a kind there isn't yet: a second of one that's in use never takes it.
export function choose(s, res, { kind = null, own = null, max = 0 } = {}) {
  const all = (s.pool || []).filter(d => d.res === res), room = !max || all.length < max;
  let right = all.filter(d => (kind || own ? kindOf(d) === (kind || own) : d.std !== false));
  if (!right.length) {
    if (room) return { make: true };
    if (kind) return { none: true };
    const free = all.filter(d => !d.lease), newest = [...(free.length ? free : all)].sort((a, b) => newer(iosOf(b), iosOf(a)))[0];
    right = all.filter(d => newest && d.runtime === newest.runtime);
  }
  const free = right.filter(d => !d.lease).sort((a, b) => (a.failed || 0) - (b.failed || 0) || (a.lastUsed || 0) - (b.lastUsed || 0));
  if (free.length) return { free };
  return !max || all.length < max - 1 ? { make: true } : { busy: right };
}

// Take a simulator for a lease, or a name for a new one (choose). Called inside withState. Prefers the one this agent
// used last, still up if it can be, then one nobody has used, then the one idle longest. clean: the last job's apps
// and settings have to go first. up: it's running and as this job wants it, so there's nothing to start.
export function claim(s, lease, res, sp, { clean = 'other-agent', max = 0, fresh = false, photos = false } = {}) {
  s.pool ||= [];
  const named = sp.std === false, got = choose(s, res, { [named ? 'kind' : 'own']: kindOf(sp), max });
  if (got.busy || got.none) return got;
  const mine = (got.free || []).filter(d => d.lastWho === lease.who);
  let dev = got.free && (mine.find(d => d.booted) || mine[0] || got.free.find(d => !d.lastWho) || got.free.find(d => !d.booted) || got.free[0]);
  const create = !dev;
  if (create) {
    let n = 1;
    while (s.pool.some(d => d.name === `${PREFIX}${n}`)) n++;
    dev = { name: `${PREFIX}${n}`, udid: null, res, type: sp.type, runtime: sp.runtime, what: `${sp.typeName}, ${sp.runtimeName}`, created: now() };
    s.pool.push(dev);
  }
  const wipe = !create && !!dev.lastWho && (fresh || clean === 'always' || (clean === 'other-agent' && dev.lastWho !== lease.who));
  const was = !!dev.booted, up = was && !!dev.photos === photos;
  Object.assign(dev, { lease: lease.id, who: lease.who, since: now(), booted: up, std: !named && kindOf(dev) === kindOf(sp) });
  delete dev.upUntil;
  return { dev: { ...dev }, create, clean: wipe, up, was };
}

// What a job hears that asks for a kind there isn't and won't be.
function noKind(s, res, sp, max) {
  const all = (s.pool || []).filter(d => d.res === res), n = new Map();
  for (const d of all) n.set(words(d), (n.get(words(d)) || 0) + 1);
  const spare = all.filter(d => !d.lease).sort((a, b) => n.get(words(b)) - n.get(words(a)) || (a.lastUsed || 0) - (b.lastUsed || 0))[0] || all[0];
  return `this Mac keeps ${max} simulators and makes no more, and none of them is an ${sp.typeName}, ${sp.runtimeName}. It has: ${[...n].map(([k, c]) => (c > 1 ? `${k} (${c})` : k)).join('; ')}. Use one of those. `
    + `If it has to be that one, ask the person to swap one: dibs sims swap ${spare.name} --device "${sp.typeName}" --ios ${sp.runtimeName.replace(/^iOS /, '')}`;
}

// Free the devices of leases that are gone, and shut down any free device
// still booted, once the time it's kept up for its last agent is over. Called on every state read, inside the lock, so it only
// starts shutdowns and never waits for one.
export function reapPool(s, ctl = null) {
  if (!s.pool?.length) return;
  const live = new Set(s.leases.map(l => l.id));
  for (const d of s.pool) {
    if (d.lease && !live.has(d.lease)) {
      Object.assign(d, { lease: null, lastWho: d.who, lastUsed: now() });
      if (d.udid) d.booted = true;   // it may have booted before its lease died
    }
    if (!d.lease && d.booted && d.udid && !(d.upUntil > now())) {
      (ctl ||= simctl()).shutdownLater(d.udid);
      if (d.keepUp) went(d, d.dropped ? 'memory' : d.upUntil ? 'time' : 'its job died');
      d.booted = false; delete d.upUntil; delete d.dropped;
    }
  }
}
// Why a simulator wasn't there for its agent's next job, in the event log: on 2026-12-30 one job in 21 got one
// that was still up, and it took the Mac's own log to see that the agents' scripts had shut the others down.
const went = (d, why) => event({ kind: 'sim', act: 'down', name: d.name, why });
// The machine is short of memory and somebody waits for it: simulators only kept up for later go now, if that
// gives the waiter enough. Going for a 14 GB job that lacks 8 frees nothing for it and costs the next start.
// short: the bytes it lacks (shortOf); 0 when only the machine's own pressure counts.
export function dropKept(s, ctl = null, short = 0, cfg = null) {
  const kept = (s.pool || []).filter(d => !d.lease && d.booted && d.upUntil > now());
  if (short > kept.reduce((a, d) => a + bytes((cfg && poolOf(cfg, d.res) || POOL_DEFAULTS).perSim), 0)) return 0;
  for (const d of kept) { d.upUntil = 1; d.dropped = true; }
  if (kept.length) reapPool(s, ctl);
  return kept.length;
}
export const shortOf = v => (v.need != null && v.free != null ? v.need + (v.reserve || 0) + (v.untouched || 0) - v.free : 0);

// Free pool devices a lease's command names outright (xcodebuild -destination
// name=dibs-pool-1, simctl boot <udid>) that no other live lease's command names.
// A pool device used that way, under sim instead of its pool's own resource,
// is booted by the command and never by a pool lease, so nothing knew to shut
// it down: on 2026-11-27 dibs-pool-1 sat booted and idle after an agent's
// xcodebuild test, holding 3 GB while the disk was under the floor.
const cmdText = l => (Array.isArray(l?.cmd) ? l.cmd.join(' ') : String(l?.cmd || ''));
const names = (text, d) => (d.udid && text.includes(d.udid)) || new RegExp(`${d.name}(?!\\d)`).test(text);
export function namedFree(s, lease) {
  const text = cmdText(lease);
  if (!text.includes(PREFIX) && !(s.pool || []).some(d => d.udid && text.includes(d.udid))) return [];
  const others = (s.leases || []).filter(l => l.id !== lease.id).map(cmdText);
  // One kept up for its agent's next job was up before this one, which may only build for it.
  return (s.pool || []).filter(d => !d.lease && d.udid && !(d.booted && d.upUntil > now()) && names(text, d) && !others.some(o => names(o, d)));
}
// When such a run ends: shut down the pool devices it named. Called inside withState, so it only starts the shutdowns.
export function shutNamed(s, lease, ctl = null) {
  for (const d of namedFree(s, lease)) { (ctl ||= simctl()).shutdownLater(d.udid); d.booted = false; }
}

// Memory one more simulator needs, and how many fit now. Devices still
// booting haven't taken their memory yet, so they're counted here.
export function poolRoom(s, cfg, r, m = machine()) {
  const per = bytes(poolOf(cfg, r).perSim);
  const total = m.memTotal || os.totalmem();
  const keep = total * cfg.minFreeMem / 100;
  const booting = (s.pool || []).filter(d => d.res === r && d.lease && !d.booted).length;
  const free = total * m.memFree / 100 - booting * per;
  return { per, keep, free, booting, fits: Math.max(0, Math.floor((free - keep) / per)) };
}

// For verdict(): a pool resource waits while booting another simulator would
// push the machine under minFreeMem. Like the ram rule, that doesn't apply when
// nothing else holds anything, since then waiting can't free memory. Settling after
// a start does: on 2026-12-30 one began at load 402, 16 s after the last was up, because no job was running.
export function poolBlock(s, me, cfg, mine, m = machine(), t = now()) {
  for (const r of me.res) {
    if (!resCfg(cfg, r).pool || mine.has(r)) continue;
    // Its own is still up: nothing to start, and its memory is already in the reading.
    // Not one that another of its agent's jobs, granted a moment ago, is about to take.
    const kept = (s.pool || []).filter(d => d.res === r && !d.lease && d.booted && d.upUntil > t && d.lastWho === me.who && (me.simKind ? kindOf(d) === me.simKind : d.std !== false)).length;
    if (!me.newSim && kept > s.leases.filter(l => l.who === me.who && l.id !== me.id && needsOne(s, l, cfg, t)).length) continue;
    const { max } = poolOf(cfg, r), got = me.noSim ? {} : choose(s, r, { kind: me.simKind, max });
    if (got.busy) return { rule: 'simbusy', why: `${r}: ${got.busy.map(d => `${d.name} (${words(d)})`).join(', ')} in use, and this Mac keeps ${max} simulators`, on: r, ahead: s.leases.find(l => got.busy.some(d => d.lease === l.id)) };
    const wait = startBlock(s, me, cfg, m, t);
    if (wait) return { ...wait, on: r };
    if (!s.leases.length) continue;
    const room = poolRoom(s, cfg, r, m);
    if (room.fits < 1)
      return { rule: 'ram', why: `${r}: ${gb(Math.max(room.free, 0))} memory free${room.booting ? ` (${room.booting} still booting)` : ''}, another simulator needs ${gb(room.per)} plus the ${gb(room.keep)} kept free`, on: r,
        free: Math.max(room.free, 0), need: room.per + room.keep };
  }
  return null;
}

// One simulator starts at a time, and the next once the machine has settled. A start keeps every core busy for 60 to
// 90 s with Apple's own programs in it (8 of 12 cores on the MacBook, 2026-12-30), and then it's over, but the
// 1-minute load average still reads 250 with 1 core in use. So settled is: cores to spare again. Or, on a Mac other
// work keeps full, the load back under twice the cores, or where it was before that start. At most SETTLE, so
// nobody is held for good. Urgent work doesn't wait for the settling.
export const SETTLE = 5 * 6e4;
const SPARE_CORES = 0.4;   // of the cores free: a dip in the middle of a start isn't its end
const coresOf = m => m.cores || hardware().cores;
const calmAt = (last, m) => Math.max(2 * coresOf(m), last?.load || 0);
const settled = (last, m) => (m.busy != null && m.busy <= coresOf(m) * (1 - SPARE_CORES)) || m.load <= calmAt(last, m);
// What to remember of a start: when it was up, and the load to come back to. One that began before the machine
// had settled from the last keeps that one's load, or each start in a row would raise the bar for the next.
export const noteStart = (last, before, t = now()) => ({ at: t, load: last && t - last.at < 2 * SETTLE && !settled(last, before) ? last.load : cpuLoad(before) });
const START_LIMIT = 6 * 6e4;   // a start is given up at 5 minutes (src/simctl.mjs BOOT_LIMIT)
// Granted a simulator that isn't up for it yet.
const needsOne = (s, l, cfg, t) => !l.noSim && !l.waitsSim && t - l.start < START_LIMIT && l.res.some(r => cfg.resources[r]?.pool && !l.covered?.includes(r)) && !(s.pool || []).some(d => d.lease === l.id && d.booted);
function startBlock(s, me, cfg, m, t) {
  const starting = s.leases.find(l => l.id !== me.id && needsOne(s, l, cfg, t));
  if (starting) return { rule: 'simstart', why: `one simulator starts at a time, and #${starting.id}'s is starting`, ahead: starting };
  const last = s.simStart;
  if (last && me.prio !== 'urgent' && t - last.at < SETTLE && !settled(last, m)) {
    const busy = m.busy != null ? `${Math.round(m.busy)} of ${coresOf(m)} cores busy` : `load ${m.load.toFixed(1)}`;
    return { rule: 'simstart', why: `the machine is settling after a simulator started (${busy}); the next one starts by ${clock(last.at + SETTLE)}`, busy, by: last.at + SETTLE };
  }
  return null;
}

// Memory a pool lease adds on top of what the job itself asked for with --mem.
export const simMem = (cfg, res) => Math.max(0, ...res.map(r => (resCfg(cfg, r).pool ? bytes(poolOf(cfg, r).perSim) : 0)));

// What a job asks for: --mem, --cpu and --disk, or the most any of its
// resources costs. A resource's own mem already counts its simulator; --mem
// names the job's own need, so a pool simulator comes on top of it. Everything
// that sizes a job uses this: dibs run and hold, dibs when, and --anywhere.
export function jobSize(cfg, res, o = {}) {
  const most = f => Math.max(...res.map(r => f(resCfg(cfg, r))));
  return {
    mem: o.mem != null ? o.mem + simMem(cfg, res) : most(c => bytes(c.mem)),
    cpu: o.cpu ?? most(c => c.cpu ?? 1),
    disk: o.disk ?? most(c => bytes(c.disk || 0)),
  };
}

// Give a lease its simulator: claim one, make it while there may be more, boot it, and take the last job's apps off.
// Returns { udid, name }, { none: true } for a job that opens one itself (--no-sim), or null when the lease has no
// pool resource. A run covered by its own session's hold uses the hold's device.
// photos: leave Apple's photo scanner on. fresh: no apps but Apple's, whoever used it last.
export async function checkout(lease, cfg, ctl = simctl(), { photos = false, fresh = false, sim = null, noSim = false } = {}) {
  const res = lease.res.find(r => resCfg(cfg, r).pool);
  if (!res) return null;
  const bare = !noSim && lease.covered?.includes(res) && peek().leases.some(l => l.kind === 'hold' && l.noSim && l.pid === lease.spid && l.res.includes(res));
  if (bare && (sim || fresh || photos)) throw new Error(`your hold is one without a simulator (--no-sim). Give it back first (dibs release ${res})`);
  // --no-sim: the job starts its own, right about now, so the next start waits for that one to settle.
  if (noSim || bare) { const m = machine(); withState(s => { s.simStart = noteStart(s.simStart, m); }); event({ kind: 'sim', act: 'own', id: lease.id }); return { none: true }; }
  if (lease.covered?.includes(res)) {
    const d = withState(s => (s.pool || []).find(d => d.res === res && d.lease && s.leases.some(l => l.id === d.lease && l.kind === 'hold' && l.pid === lease.spid)));
    if (d?.udid && sim && kindOf(d) !== kindOf(sim)) throw new Error(`your hold has ${d.name}, ${d.what || 'another kind'}, and this asks for ${sim.typeName}, ${sim.runtimeName}. Give the hold back first (dibs release ${res})`);
    if (d?.udid) return { udid: d.udid, name: d.name };
  }
  const pool = poolOf(cfg, res);
  if (!CLEAN.has(pool.clean)) die(`pool.clean is one of ${[...CLEAN].join(', ')}`);
  const sp = sim || { ...spec(pool, ctl), std: true }, before = machine();
  let devs = ctl.devices();
  // One whose iOS version is no longer installed can't be opened again: its place is free.
  const gone = withState(s => { const g = (s.pool || []).filter(d => d.res === res && !d.lease && devs.find(x => x.udid === d.udid)?.gone); if (g.length) s.pool = s.pool.filter(d => !g.includes(d)); return g; });
  for (const d of gone) { say(`${res}: deleting ${d.name}: its iOS version isn't installed anymore`); try { ctl.remove(d.udid); } catch {} }
  const c = await turn(lease, res, sp, pool, { fresh, photos });
  const save = o => withState(s => { const d = (s.pool || []).find(x => x.name === c.dev.name); if (d && d.lease === lease.id) Object.assign(d, o); });
  try {
    let { udid } = c.dev, { clean } = c;
    devs = ctl.devices();
    if (!udid || !devs.some(d => d.udid === udid)) {
      // A device of ours that the state file lost track of is adopted, and cleaned since its last user is unknown.
      const mine = madeHere();
      const stray = devs.find(d => d.name === c.dev.name && d.type === c.dev.type && d.runtime === c.dev.runtime && mine.has(d.udid));
      if (stray) { udid = stray.udid; clean = pool.clean !== 'never'; }
      else { say(`${res}: making ${c.dev.name} (${words(c.dev)})${pool.max ? `, one of at most ${pool.max}` : ''}`); udid = ctl.create(c.dev.name, c.dev.type, c.dev.runtime); noteMade(udid); }
      save({ udid });
    }
    const wipe = async () => {
      if (!clean) return;
      const r = await ctl.clean(udid);
      say(r.left.length ? `${res}: couldn't take ${r.left.join(', ')} off ${c.dev.name}, so it's still there from the last job`
        : `${res}: took the last job's apps and settings off ${c.dev.name}${c.dev.lastWho === lease.who ? '' : ', last used by another agent'}. Install your app`);
    };
    if (c.up && devs.some(d => d.udid === udid && d.state === 'Booted')) {
      await wipe();
      event({ kind: 'sim', act: 'kept', id: lease.id, name: c.dev.name });
      return { udid, name: c.dev.name };
    }
    if (c.up) save({ booted: false });   // somebody shut it down meanwhile
    else if (c.was) ctl.shutdown(udid);       // up, but not as this job wants it
    const at = devs.find(d => d.udid === udid)?.data, freed = at && !c.was ? ctl.trim(at) : 0;
    if (freed) say(`${res}: cleared ${size(freed)} of Apple's old wallpapers out of ${c.dev.name}`);
    const t = now();
    await ctl.boot(udid, { photos });
    if (now() - t > 3000) say(`${res}: booted ${c.dev.name} in ${dur(now() - t)}`);
    save({ booted: true, photos, keepUp: ms(pool.keepUp || 0) });
    withState(s => { s.simStart = noteStart(s.simStart, before); const d = s.pool.find(x => x.name === c.dev.name); if (d) delete d.failed; });
    event({ kind: 'sim', act: 'start', id: lease.id, name: c.dev.name, what: words(c.dev), made: c.create || undefined, fresh: fresh || undefined, ms: now() - t, load: before.load });
    await wipe();
    return { udid, name: c.dev.name };
  } catch (e) {
    // Let it go; reapPool shuts it down if it got as far as booting.
    withState(s => { const d = (s.pool || []).find(x => x.name === c.dev.name); if (d && d.lease === lease.id) Object.assign(d, { lease: null, lastWho: d.who, lastUsed: now(), booted: !!d.udid, failed: now() }); });
    throw new Error(`couldn't get ${c.dev.name} ready: ${e.message}`);
  }
}

// Its turn at a simulator. The line lets a job through only when one is free (poolBlock), but two can come through
// together, and then the second waits here rather than failing.
async function turn(lease, res, sp, pool, how) {
  for (let told = false; ; told = true) {
    const c = withState(s => {
      const got = claim(s, lease, res, sp, { ...how, clean: pool.clean, max: pool.max }), l = s.leases.find(x => x.id === lease.id);
      if (got.none) got.why = noKind(s, res, sp, pool.max);
      if (l && got.busy) l.waitsSim = true; else if (l) delete l.waitsSim;
      return { ...got, ended: !l };
    });
    if (c.none) throw new Error(c.why);
    if (!c.busy) return c;
    if (told && c.ended) throw new Error('its turn ended while it waited for a simulator');
    if (!told) say(`${res}: waiting for ${c.busy.map(d => `${d.name} (${words(d)})`).join(' or ')}, in use by ${[...new Set(c.busy.map(d => d.who))].join(', ')}. This Mac keeps ${pool.max} simulators and makes no more`);
    await sleep(TURN());
  }
}
const TURN = () => Number(process.env.DIBS_SIM_TURN) || 2000;

// Put a lease's simulator back in the pool: kept up for this agent's next job, its apps closed, while the
// machine has memory to spare, else shut down. If the shutdown fails, the device stays marked booted and the
// next state read retries it.
const KEEP_MEM = 25;   // % of memory free to keep one up
export function checkin(lease, ctl = simctl(), m = machine()) {
  const d = withState(s => (s.pool || []).find(x => x.lease === lease.id));
  if (!d) return;
  const want = !!d.udid && d.booted && d.keepUp > 0, room = m.memFree >= KEEP_MEM && !(m.vmPressure >= 1);
  const off = want && ctl.state(d.udid) === 'Shutdown';
  if (off) say(`your command shut ${d.name} down itself. Leave it running: dibs closes its apps and keeps it up for ${Math.max(1, Math.round(d.keepUp / 6e4))} min, so your next job on it starts at once, and shuts it down after that. If you need another iPhone or iOS version, ask for it: dibs run sim-own --ios 26.5 --device "iPhone SE" (--no-sim if your script has to make its own).`);
  const up = want && room && !off && ctl.tidy(d.udid);
  if (want && !up) went(d, off ? 'its job shut it down' : !room ? 'memory' : 'its apps could not be closed');
  const down = !up && (!d.udid || ctl.shutdown(d.udid));
  withState(s => {
    const x = (s.pool || []).find(y => y.name === d.name);
    if (x && x.lease === lease.id) Object.assign(x, { lease: null, lastWho: x.who, lastUsed: now(), booted: !down }, up && { upUntil: now() + d.keepUp });
  });
  if (up) ctl.later(d.keepUp + 1000);
}

// dibs sims [prune]: the pool, and deleting its idle devices.
// The pool as the state last recorded it, for dibs web: no simctl call and no
// write, so a device's booted state is what dibs last saw, not a fresh look.
export function poolJson(s, cfg, m = machine()) {
  const rows = (s.pool || []).map(d => ({ name: d.name, res: d.res, who: d.who || null, since: d.since || null, lastUsed: d.lastUsed || null, lastWho: d.lastWho || null, inUse: !!d.lease, creating: !d.udid }));
  const room = Object.fromEntries(poolRes(cfg).map(r => [r, { ...poolRoom(s, cfg, r, m), max: resCfg(cfg, r).slots, inUse: rows.filter(d => d.res === r && d.inUse).length }]));
  return { room, devices: rows };
}

export function sims(o, args, cfg, ctl = simctl()) {
  const devs = ctl.devices();
  const byUdid = new Map(devs.map(d => [d.udid, d]));
  // Forget devices deleted behind dibs' back; shut down free ones left booted that nobody keeps up.
  const s = withState(s => {
    s.pool = (s.pool || []).filter(d => d.lease || !d.udid || byUdid.has(d.udid));
    for (const d of s.pool) if (!d.lease && d.udid && !(d.booted && d.upUntil > now()) && byUdid.get(d.udid)?.state === 'Booted') { ctl.shutdownLater(d.udid); d.booted = false; }
    return s;
  });
  const tracked = new Set(s.pool.map(d => d.udid));
  const mine = madeHere();
  const strays = devs.filter(d => ours(d.name) && !tracked.has(d.udid) && mine.has(d.udid));
  const others = devs.filter(d => ours(d.name) && !tracked.has(d.udid) && !mine.has(d.udid));
  if (args[0] === 'prune') return prune(ctl, byUdid, strays);
  if (args[0] === 'swap') return swap(o, args[1], cfg, ctl);
  if (args[0]) die(`dibs sims lists the simulators; dibs sims swap <name> makes one another kind, dibs sims prune deletes the idle ones. Unknown: ${args[0]}`);
  const t = now();
  const rows = s.pool.map(d => {
    const real = byUdid.get(d.udid) || {};
    return { ...d, state: d.udid ? real.state || 'missing' : 'creating', disk: real.size ?? null };
  });
  if (o.json) {
    const room = Object.fromEntries(poolRes(cfg).map(r => [r, { ...poolRoom(s, cfg, r), max: resCfg(cfg, r).slots, inUse: rows.filter(d => d.res === r && d.lease).length }]));
    return console.log(JSON.stringify({ room, devices: rows, untracked: strays, otherDibs: others }, null, 1));
  }
  for (const r of poolRes(cfg)) {
    const room = poolRoom(s, cfg, r);
    const inUse = rows.filter(d => d.res === r && d.lease).length;
    console.log(`${r}: ${inUse} in use, at most ${Math.min(resCfg(cfg, r).slots, poolOf(cfg, r).max || Infinity)} at once; memory fits ${room.fits} more now `
      + `(${gb(Math.max(room.free, 0))} free, ${gb(room.keep)} kept free, ${gb(room.per)} each)`);
  }
  for (const d of others) console.log(`  ${d.name.padEnd(13)} ${d.udid.padEnd(36)} ${d.state.padEnd(9)} not made by this dibs (${HOME}); another dibs on this Mac may be using it, so prune leaves it alone`);
  if (!rows.length && !strays.length) return console.log('no pool devices yet. The first `dibs run sim-own -m "..." -- <cmd>` creates one.');
  for (const d of rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    const use = d.lease ? `in use by ${d.who} for ${dur(t - d.since)}` : d.lastUsed ? `idle ${dur(t - d.lastUsed)}, ${d.upUntil > t ? `kept up for ${d.lastWho} until ${clock(d.upUntil)}` : `last used by ${d.lastWho}`}` : 'never used';
    console.log(`  ${d.name.padEnd(13)} ${String(d.udid || '').padEnd(36)} ${d.state.padEnd(9)} ${d.what ? `${d.what}; ` : ''}${use}${d.disk != null ? `, ${size(d.disk)} on disk` : ''}`);
  }
  for (const d of strays) console.log(`  ${d.name.padEnd(13)} ${d.udid.padEnd(36)} ${d.state.padEnd(9)} not tracked (left from an older state file); prune deletes it`);
  console.log('dibs opens and closes these, and makes no others once there are as many as pool.max. Another kind: dibs sims swap <name> --device "..." --ios ...');
}

const COSTLY = 'A new one writes about 8 GB to the SSD at its first start';
function prune(ctl, byUdid, strays) {
  // An agent making room would have the next job make them all again.
  if (actor().agent && !strays.length) die(`only the person at this computer deletes simulators. ${COSTLY}, so dibs keeps the ones there are`);
  const all = !actor().agent;
  const gone = withState(s => {
    const idle = all ? (s.pool || []).filter(d => !d.lease) : [];
    s.pool = (s.pool || []).filter(d => !idle.includes(d));
    return { idle, busy: s.pool.filter(d => d.lease).map(d => d.name) };
  });
  let freed = 0;
  const done = [];
  for (const d of [...gone.idle.filter(d => d.udid && byUdid.has(d.udid)), ...strays]) {
    if (!ours(d.name)) continue;   // never anything dibs didn't name
    ctl.shutdown(d.udid);
    try { ctl.remove(d.udid); done.push(d.name); freed += byUdid.get(d.udid)?.size || 0; }
    catch (e) { say(`couldn't delete ${d.name}: ${e.message}`); process.exitCode = 1; }
  }
  console.log(done.length ? `deleted ${done.join(', ')}, about ${size(freed)} freed` : 'no idle pool devices to delete');
  if (gone.busy.length) console.log(`kept ${gone.busy.join(', ')}: in use`);
}

// dibs sims swap dibs-pool-2 --device "iPhone SE" --ios 26.5: the one way a simulator becomes another kind.
function swap(o, name, cfg, ctl) {
  if (actor().agent) die(`only the person at this computer swaps a simulator for another kind. ${COSTLY}. Ask them to run this line, or use a kind there is: dibs sims`);
  const old = (peek().pool || []).find(d => d.name === name);
  if (!old) die(`${name ? `no simulator called ${name}` : 'say which one'}. dibs sims lists them`);
  const sp = wanted(o, poolOf(cfg, old.res), ctl);
  if (kindOf(sp) === kindOf(old)) die(`${name} is an ${words(old)} already`);
  const taken = withState(s => { const d = s.pool.find(x => x.name === name); if (!d || d.lease) return d || {}; s.pool = s.pool.filter(x => x !== d); return null; });
  if (taken) die(`${name} is in use${taken.who ? ` by ${taken.who}` : ''}. Try again when it's free`);
  if (old.udid) { ctl.shutdown(old.udid); try { ctl.remove(old.udid); } catch {} }
  const udid = ctl.create(name, sp.type, sp.runtime);
  noteMade(udid);
  withState(s => { (s.pool ||= []).push({ name, udid, res: old.res, type: sp.type, runtime: sp.runtime, what: `${sp.typeName}, ${sp.runtimeName}`, std: !!sp.std, created: now(), lease: null, booted: false }); });
  console.log(`${name} is an ${sp.typeName}, ${sp.runtimeName} now. Its first start takes longer`);
}
