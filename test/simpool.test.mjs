// The simulator pool, against a fake simctl: unit rules first, then the real
// binary handing out devices, surviving a kill -9 and pruning.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { HOME, SIMCTL, G, MACHINE, tmp, shared, sync as dibs, bg as spawnDibs, until, BIN } from './helpers.mjs';
import { inProcess } from '../src/util.mjs';
import { spec, wanted, choose, claim, reapPool, dropKept, shortOf, poolRoom, poolBlock, simMem, checkout, checkin, noteStart, SETTLE, PREFIX } from '../src/simpool.mjs';
import { simctl, stopScans, openApps } from '../src/simctl.mjs';
import { DEFAULT_CONFIG } from '../src/config.mjs';
import { withState } from '../src/state.mjs';
import { runArgs } from '../src/later.mjs';
import { verdict } from '../src/schedule.mjs';

const BIG_MAC = { ...MACHINE, memTotal: 16 * G };

const RUNTIMES = [
  { identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-6', name: 'iOS 18.6', version: '18.6', platform: 'iOS', isAvailable: true,
    supportedDeviceTypes: [{ identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16', name: 'iPhone 16', productFamily: 'iPhone' }] },
  { identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5', name: 'iOS 26.5', version: '26.5', platform: 'iOS', isAvailable: true,
    supportedDeviceTypes: [
      { identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro', name: 'iPhone 17 Pro', productFamily: 'iPhone' },
      { identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17', name: 'iPhone 17', productFamily: 'iPhone' },
      { identifier: 'com.apple.CoreSimulator.SimDeviceType.iPad-Air-11-inch-M3', name: 'iPad Air 11-inch (M3)', productFamily: 'iPad' }] },
  { identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-26-0', name: 'watchOS 26.0', version: '26.0', platform: 'watchOS', isAvailable: true, supportedDeviceTypes: [] },
];
// Somebody's own simulator, which dibs must never touch.
const THEIRS = { udid: 'USER-0001', name: 'iPhone 17 Pro', state: 'Booted', runtime: RUNTIMES[1].identifier, type: RUNTIMES[1].supportedDeviceTypes[0].identifier, size: 5 * G };

// A CoreSimulator of its own: a JSON file test/fake-simctl.mjs plays from.
// keepUp: how long a simulator stays up after a job; not at all here, unless a test is about that.
function world(t, { keepUp = 0, ...extra } = {}, file = path.join(tmp(t, 'simpool'), 'simctl.json')) {
  fs.writeFileSync(file, JSON.stringify({ runtimes: RUNTIMES, devices: [{ ...THEIRS }], log: [], ...extra }));
  const home = path.join(path.dirname(file), 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ resources: { 'sim-own': { pool: { keepUp } } } }));
  return { home, file, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

// The in-process tests use the home and fake simctl helpers.mjs set up before src loaded.
const unit = world(shared(), {}, SIMCTL);
Object.assign(process.env, { DIBS_FAKE_MACHINE: JSON.stringify(BIG_MAC) });

const POOL = { ...DEFAULT_CONFIG.resources['sim-own'].pool, keepUp: 0 };
const poolCfg = pool => ({ ...DEFAULT_CONFIG, roomyMemFree: 101, resources: { ...DEFAULT_CONFIG.resources, 'sim-own': { ...DEFAULT_CONFIG.resources['sim-own'], pool: { ...POOL, ...pool } } } });
const cfg = poolCfg({});
const SPEC = { type: 'T17', runtime: 'R26', typeName: 'iPhone 17', runtimeName: 'iOS 26.5' };

test('new devices get the newest iOS runtime and an iPhone 17, unless the config names others', () => {
  const sp = spec(POOL, simctl());
  assert.equal(sp.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-26-5');
  assert.equal(sp.type, 'com.apple.CoreSimulator.SimDeviceType.iPhone-17');
  const old = spec({ ...POOL, runtime: 'iOS 18.6', deviceType: 'iPhone 16' }, simctl());
  assert.equal(old.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-18-6');
  assert.equal(old.type, 'com.apple.CoreSimulator.SimDeviceType.iPhone-16');
});

test('one simulator is opened and closed again, however big it gets: never erased, never made twice', async t => {
  const w = world(shared(), {}, SIMCTL);
  t.after(() => { withState(s => { s.pool = []; }); world(shared(), {}, SIMCTL); });
  const names = new Set();
  // The fake adds 1 GB a boot.
  for (let id = 901; id < 913; id++) {
    const lease = { id, who: id % 3 ? 'ann' : 'bob', kind: 'run', res: ['sim-own'], pid: process.pid, start: Date.now() };
    withState(s => { s.leases.push(lease); });
    names.add((await checkout(lease, cfg, undefined, { fresh: id % 4 === 0 })).udid);
    checkin(lease);
    withState(s => { s.leases = s.leases.filter(l => l.id !== id); });
  }
  const log = w.read().log.map(l => l.split(' ')[0]), n = k => log.filter(x => x === k).length;
  assert.deepEqual([names.size, n('create'), n('erase'), n('delete'), n('boot')], [1, 1, 0, 0, 12]);
  assert.ok(n('clean') >= 7, 'cleaned between agents and for --fresh');
});

test('new devices are named dibs-pool-N, and a free one goes back to the agent that used it last', () => {
  const s = { leases: [], queue: [] }, max = 4, free = () => { for (const d of s.pool) Object.assign(d, { lease: null, lastWho: d.who, lastUsed: Number(d.name.slice(-1)) }); };
  const a = claim(s, { id: 1, who: 'ann' }, 'sim-own', SPEC, { max });
  const b = claim(s, { id: 2, who: 'bob' }, 'sim-own', SPEC, { max });
  assert.deepEqual([a.dev.name, b.dev.name, a.create, b.create], [`${PREFIX}1`, `${PREFIX}2`, true, true]);
  free();
  const again = claim(s, { id: 3, who: 'bob' }, 'sim-own', SPEC, { max });
  assert.deepEqual([again.dev.name, again.create, again.clean], [`${PREFIX}2`, false, false]);
  const other = claim(s, { id: 4, who: 'cat' }, 'sim-own', SPEC, { max });
  assert.deepEqual([other.dev.name, other.clean], [`${PREFIX}1`, true]);
  // Another device type or runtime never shares a device.
  assert.equal(claim(s, { id: 5, who: 'ann' }, 'sim-own', { ...SPEC, runtime: 'R18', std: false }, { max }).dev.name, `${PREFIX}3`);
});

test('at most max simulators: a second of a kind leaves the last place for another kind, and past max a job waits or hears what there is', () => {
  const dev = (n, o) => ({ name: `${PREFIX}${n}`, udid: `U${n}`, res: 'sim-own', type: 'T17', runtime: 'x.iOS-27-3', lease: null, ...o }), busy = { lease: 9, who: 'bob' };
  const pick = (pool, how = {}) => { const r = choose({ pool }, 'sim-own', { max: 3, ...how }); return r.free ? r.free.map(d => d.name.slice(-1)).join('') : Object.keys(r)[0]; };
  const old = { kind: 'T17|x.iOS-26-5' };
  assert.equal(pick([]), 'make');
  assert.equal(pick([dev(1)]), '1', 'a free one is opened again, not a second made');
  assert.equal(pick([dev(1, busy)]), 'make');
  assert.equal(pick([dev(1, busy), dev(2, busy)]), 'busy', 'the last place is for a kind there is none of');
  assert.equal(pick([dev(1, busy), dev(2, busy)], old), 'make');
  const full = [dev(1, busy), dev(2, busy), dev(3, { runtime: 'x.iOS-26-5', std: false })];
  assert.equal(pick(full), 'busy', "a job that names no kind waits for its own, and doesn't get an older iOS at random");
  assert.equal(pick(full, old), '3');
  assert.equal(pick(full, { kind: 'SE|x.iOS-26-5' }), 'none');
  // After an iOS update none is of the newest kind: a job that names none still gets one, on the newest there is.
  assert.equal(pick([dev(1), dev(2), dev(3, { runtime: 'x.iOS-26-5' })], { own: 'T17|x.iOS-28-0' }), '12');
  assert.equal(pick(Array.from({ length: 9 }, (_, i) => dev(i + 1, busy)), { max: 0 }), 'make', '0: no limit');
});

test('pool.clean: always, never, or when somebody else had it; nothing is erased, whatever an older config says', async t => {
  const used = () => ({ leases: [], queue: [], pool: [{ name: `${PREFIX}1`, udid: 'U', res: 'sim-own', type: 'T17', runtime: 'R26', lastWho: 'ann' }] });
  const get = (who, clean, o) => claim(used(), { id: 1, who }, 'sim-own', SPEC, { clean, max: 3, ...o }).clean;
  assert.deepEqual([get('ann', 'always'), get('bob', 'never'), get('ann', 'other-agent'), get('bob', 'other-agent'), get('ann', 'never', { fresh: true })], [true, false, false, true, true]);
  const w = world(t), log = pool => {
    fs.writeFileSync(path.join(w.home, 'config.json'), JSON.stringify({ resources: { 'sim-own': { pool: { keepUp: 0, ...pool } } } }));
    const from = w.read().log.length;
    for (const who of ['ann', 'bob']) assert.equal(sync(w, who, ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'true']).code, 0);
    return w.read().log.slice(from).map(l => l.split(' ')[0]).filter(x => !['boot', 'shutdown'].includes(x)).join(' ');
  };
  assert.deepEqual([log({ erase: 'never' }), log({ erase: 'other-agent' }), log({ erase: 'always' }), log({ clean: 'never' })], ['create clean', 'clean clean', 'clean clean', '']);
});

test('free memory decides how many simulators boot, counting ones still booting', () => {
  const m = { ...BIG_MAC, memFree: 40 };   // 6.4G free, 2.4G kept free, 2G each
  const s = { leases: [{ id: 9, res: ['test'] }], queue: [], pool: [] };
  assert.equal(poolRoom(s, cfg, 'sim-own', m).fits, 2);
  s.pool.push({ res: 'sim-own', lease: 9, booted: false });
  assert.equal(poolRoom(s, cfg, 'sim-own', m).fits, 1);
  s.pool.push({ res: 'sim-own', lease: 10, booted: false });
  const me = { res: ['sim-own'] };
  assert.equal(poolBlock(s, me, cfg, new Set(), m).rule, 'simbusy', 'two are in use, and the third place is for another kind');
  const any = poolCfg({ max: 0 });
  assert.equal(poolBlock(s, me, any, new Set(), m).rule, 'ram');
  assert.equal(poolBlock(s, me, any, new Set(['sim-own']), m), null, 'your own hold covers you');
  assert.equal(poolBlock({ ...s, leases: [] }, me, any, new Set(), m), null, 'nothing running: nothing to wait for');
  assert.equal(poolBlock(s, { res: ['test'] }, any, new Set(), m), null);
});

test("a sim-own run waits when free memory can't fit another simulator", () => {
  process.env.DIBS_FAKE_MACHINE = JSON.stringify({ ...BIG_MAC, memFree: 20 });
  try {
    const s = { leases: [{ id: 1, res: ['test'], mem: G, cpu: 1, kind: 'run', pid: 1, who: 'x', start: Date.now(), key: 'k' }], queue: [] };
    const v = verdict(s, { id: 2, res: ['sim-own'], mem: G, cpu: 1, disk: 0, pid: 1, who: 'y', enq: Date.now(), key: 'k' }, cfg, []);
    assert.equal(v.ok, false);
    assert.equal(v.rule, 'ram');
    assert.match(v.why, /sim-own: .* another simulator needs 2\.0G/);
    assert.ok(Math.abs(shortOf(v) - 1.2 * G) < 0.05 * G, 'it lacks 1.2 GB: 3.2 free, 2.4 kept free, 2 for itself');
  } finally { process.env.DIBS_FAKE_MACHINE = JSON.stringify(BIG_MAC); }
});

test('--mem counts the job; the simulator is added on top', () => {
  assert.equal(simMem(cfg, ['sim-own']), 2 * G);
  assert.equal(simMem(cfg, ['test']), 0);
});

test('checkout creates and boots, checkin shuts down; the same agent gets the device back as it was, another gets it cleaned', async t => {
  const lease = (id, who) => withState(s => { const l = { id, res: ['sim-own'], who, kind: 'run', pid: process.pid, start: Date.now() }; s.leases.push(l); return l; });
  const drop = id => withState(s => { s.leases = s.leases.filter(l => l.id !== id); });
  const a = await checkout(lease(101, 'ann'), cfg);
  assert.equal(a.name, `${PREFIX}1`);
  assert.equal(unit.read().devices.find(d => d.udid === a.udid).state, 'Booted');
  checkin({ id: 101 }); drop(101);
  assert.equal(unit.read().devices.find(d => d.udid === a.udid).state, 'Shutdown');
  const again = await checkout(lease(102, 'ann'), cfg);
  checkin({ id: 102 }); drop(102);
  const other = await checkout(lease(103, 'bob'), cfg);
  checkin({ id: 103 }); drop(103);
  assert.equal(again.udid, a.udid);
  assert.equal(other.udid, a.udid);
  const log = unit.read().log;
  assert.equal(log.filter(l => l.startsWith('create')).length, 1, 'one device, reused');
  assert.deepEqual(log.filter(l => /^(erase|clean|delete)/.test(l)), [`clean ${a.udid}`], 'cleaned once, for the other agent');
  assert.equal(unit.read().devices.find(d => d.udid === THEIRS.udid).state, 'Booted', "someone else's simulator is untouched");
});

test('a run under its own sim-own hold gets the held device, which stays booted after the run', async () => {
  const add = l => withState(s => { s.leases.push(l); return l; });
  const drop = (...ids) => withState(s => { s.leases = s.leases.filter(l => !ids.includes(l.id)); });
  const hold = add({ id: 201, res: ['sim-own'], who: 'ann', kind: 'hold', pid: process.pid, start: Date.now(), expires: Date.now() + 6e5 });
  try {
    const held = await checkout(hold, cfg);
    const run = add({ id: 202, res: ['sim-own'], who: 'ann', kind: 'run', pid: process.pid, spid: process.pid, covered: ['sim-own'], start: Date.now() });
    assert.deepEqual(await checkout(run, cfg), held);
    checkin(run); drop(202);
    assert.equal(unit.read().devices.find(d => d.udid === held.udid).state, 'Booted');
    checkin(hold);
    assert.equal(unit.read().devices.find(d => d.udid === held.udid).state, 'Shutdown');
  } finally { drop(201, 202); }
});

test('a run under its own sim-own hold without a simulator gets none either', async () => {
  const add = l => withState(s => { s.leases.push(l); return l; });
  const starts = unit.read().log.length;
  try {
    assert.deepEqual(await checkout(add({ id: 211, res: ['sim-own'], who: 'ann', kind: 'hold', noSim: true, pid: process.pid, start: Date.now(), expires: Date.now() + 6e5 }), cfg, undefined, { noSim: true }), { none: true });
    const run = add({ id: 212, res: ['sim-own'], who: 'ann', kind: 'run', pid: process.pid, spid: process.pid, covered: ['sim-own'], start: Date.now() });
    assert.deepEqual(await checkout(run, cfg), { none: true });
    await assert.rejects(checkout(run, cfg, undefined, { fresh: true }), /your hold is one without a simulator/);
    assert.equal(unit.read().log.length, starts);
  } finally { withState(s => { s.leases = s.leases.filter(l => ![211, 212].includes(l.id)); }); }
});

test('a device whose lease died is freed and shut down on the next state read', async () => {
  const udid = unit.read().devices.find(d => d.name === `${PREFIX}1`).udid;
  await simctl().boot(udid);
  withState(s => { s.pool.find(d => d.udid === udid).lease = 999; });   // lease 999 doesn't exist
  const d = withState(s => s.pool.find(x => x.udid === udid));
  assert.equal(d.lease, null);
  assert.equal(d.lastWho, d.who);
  assert.equal(unit.read().devices.find(x => x.udid === udid).state, 'Shutdown');
});

test('a state read leaves devices in use, and ones already shut down, alone', () => {
  let calls = 0;
  const ctl = { shutdownLater: () => calls++ };
  const s = { leases: [{ id: 1 }], pool: [{ name: 'a', udid: 'A', lease: 1, booted: true }, { name: 'b', udid: 'B', lease: null, booted: false }] };
  reapPool(s, ctl);
  assert.equal(calls, 0);
  assert.equal(s.pool[0].lease, 1);
});

// The real binary.
const opts = (w, agent) => ({ agent, env: { DIBS_FAKE_SIMCTL: w.file, DIBS_FAKE_MACHINE: JSON.stringify(BIG_MAC) } });
const sync = (w, agent, args) => dibs(w.home, args, opts(w, agent));
const bg = (t, w, agent, args) => spawnDibs(t, w.home, args, opts(w, agent));
const pool = w => JSON.parse(sync(w, 'viewer', ['sims', '--json']).out);
const held = w => JSON.parse(sync(w, 'viewer', ['--json']).out).held;

test('dibs run sim-own puts a private booted simulator in $SIM and shuts it down after', t => {
  const w = world(t);
  const r = sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'sh', '-c', 'echo "$SIM $SIM_NAME"']);
  assert.equal(r.code, 0, r.err);
  const dev = w.read().devices.find(d => d.name === `${PREFIX}1`);
  assert.equal(r.out, `${dev.udid} ${PREFIX}1\n`);
  assert.equal(dev.state, 'Shutdown');
  assert.deepEqual(w.read().log.filter(l => !l.startsWith('shutdown')), [`create ${PREFIX}1`, `boot ${dev.udid}`]);
  const p = pool(w);
  assert.equal(p.devices[0].lastWho, 'ann');
  assert.equal(p.devices[0].lease, null);
});

test("Apple's photo scanner is stopped in a pool simulator unless the job says --photos, run or hold, whichever came before", t => {
  const w = world(t), scans = () => w.read().devices.find(d => d.name === `${PREFIX}1`).scans;
  const run = (...flags) => { const r = sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', ...flags, '--', 'true']); assert.equal(r.code, 0, r.err); return scans(); };
  assert.equal(run(), false);
  assert.equal(run('--photos'), true);
  assert.equal(run(), false, 'the next job gets it quiet again');
  assert.equal(sync(w, 'ann', ['hold', '-m', 'check how dibs handles this', 'sim-own', '--for', '5m', '--photos']).code, 0);
  assert.equal(scans(), true);
  assert.equal(sync(w, 'ann', ['release', 'sim-own']).code, 0);
});

test("stopping the scanner only ever runs inside that simulator: the Mac's own looks after the person's photos", () => {
  const all = stopScans('ABC-1');
  assert.deepEqual(all.map(a => a.at(-1)), ['system/com.apple.mediaanalysisd', 'system/com.apple.photoanalysisd']);
  for (const a of all) assert.deepEqual(a.slice(0, 4), ['spawn', 'ABC-1', 'launchctl', 'bootout']);
});

test("a simulator stays up for its agent's next job: no start, its apps closed, and another agent's job gets a clean one", t => {
  const w = world(t, { keepUp: '5m' }), run = (who, ...flags) => { const r = sync(w, who, ['run', '-m', 'check how dibs handles this', 'sim-own', ...flags, '--', 'sh', '-c', 'echo $SIM_NAME']); assert.equal(r.code, 0, r.err); return r.out.trim(); };
  const log = () => w.read().log.map(l => l.split(' ')[0]), starts = () => log().filter(x => x === 'boot').length;
  const dev = n => w.read().devices.find(d => d.name === n);
  const mine = run('ann');
  assert.equal(dev(mine).state, 'Booted');
  assert.deepEqual(log(), ['create', 'boot', 'tidy', 'later'], 'and one look later, to shut it down');
  assert.match(sync(w, 'viewer', ['sims']).out, /kept up for ann until \d/);
  assert.equal(run('ann'), mine);
  assert.equal(starts(), 1, 'no second start');
  // Without the last job's apps when it asks: cleaned while it's up, so that's no start either.
  run('ann', '--fresh');
  assert.deepEqual([starts(), log().filter(x => x === 'clean').length], [1, 1]);
  // With the photo scanner it was started without, it has to start again.
  run('ann', '--photos');
  assert.deepEqual([starts(), dev(mine).scans], [2, true]);
  run('ann');
  // Another agent gets the same one, cleaned and still up. Nothing is made for it.
  assert.equal(run('bob'), mine);
  assert.deepEqual([starts(), log().filter(x => x === 'clean').length, log().filter(x => x === 'create' || x === 'erase').length], [3, 2, 1]);
});

test('a kept simulator goes down when its time is over, when memory is short, and when its job was killed', async t => {
  const kept = { name: `${PREFIX}1`, udid: 'U', res: 'sim-own', type: 'T17', runtime: 'R26', lease: null, booted: true, lastWho: 'ann' };
  const downs = [], ctl = { shutdownLater: u => downs.push(u) }, s = o => ({ leases: [], queue: [], pool: [{ ...kept, ...o }] });
  const still = s({ upUntil: Date.now() + 6e4 });
  reapPool(still, ctl);
  assert.deepEqual([downs.length, still.pool[0].booted], [0, true]);
  assert.equal(dropKept(still, ctl, 8 * G), 0, 'a job that lacks 8 GB gets nowhere with the 2 it holds');
  assert.equal(still.pool[0].booted, true);
  assert.equal(dropKept(still, ctl, 1.5 * G), 1, 'somebody waits for memory, and this is enough');
  assert.deepEqual([downs.length, still.pool[0].booted], [1, false]);
  reapPool(s({ upUntil: Date.now() - 1 }), ctl);
  assert.equal(downs.length, 2);
  const killed = { ...s({ lease: 7, who: 'ann' }) };
  reapPool(killed, ctl);
  assert.equal(downs.length, 3, 'a dead job keeps nothing up');
  // And for real: the look dibs schedules is _reap.
  const w = world(t, { keepUp: '1s' });
  assert.equal(sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'true']).code, 0);
  await new Promise(r => setTimeout(r, 1100));
  assert.equal(sync(w, 'ann', ['_reap']).code, 0);
  assert.equal(w.read().devices.find(d => d.name === `${PREFIX}1`).state, 'Shutdown');
});

// 2026-12-30: under 0.0.210 one job in 21 got a simulator that was still up. The agents' scripts shut theirs down as
// their last step, and a build that only named one had dibs shut it down after.
const SHUT = `const fs=require('fs');const w=JSON.parse(fs.readFileSync(process.argv[1]));w.devices.find(d=>d.udid===process.env.SIM).state='Shutdown';fs.writeFileSync(process.argv[1],JSON.stringify(w))`;
test('a command that shuts its own simulator down hears to leave it running, and the event log says why it was gone', t => {
  const w = world(t, { keepUp: '10m' }), run = (...cmd) => sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', ...cmd]);
  const r = run(process.execPath, '-e', SHUT, w.file);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /your command shut dibs-pool-1 down itself\. Leave it running: dibs closes its apps and keeps it up for 10 min, so your next job on it starts at once/);
  const sims = () => fs.readFileSync(path.join(w.home, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'sim').map(e => e.why || e.act);
  assert.deepEqual(sims(), ['start', 'its job shut it down']);
  assert.doesNotMatch(run('true').err, /Leave it running/);
  assert.deepEqual(sims().slice(2), ['start']);
  // simctl not answering is no reason to blame the command.
  fs.writeFileSync(w.file, JSON.stringify({ ...w.read(), mute: true }));
  assert.doesNotMatch(run('true').err, /Leave it running/);
});

// The MacBook, 2026-12-30: jobs that needed another iPhone or iOS version set the lent simulator aside and started their own.
test('--ios and --device: a job gets the kind it asks for, kept up for the next that asks for the same, and never for another', t => {
  const w = world(t, { keepUp: '10m' }), run = (...flags) => sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', ...flags, '--', 'sh', '-c', 'echo $SIM_NAME']);
  const got = (...flags) => { const r = run(...flags); assert.equal(r.code, 0, r.err); const d = w.read().devices.find(x => x.name === r.out.trim()); return [d.name, d.type.split('.').pop(), d.runtime.split('.').pop()]; };
  const starts = () => w.read().log.filter(l => l.startsWith('boot')).length;
  const own = got(), old = got('--ios', '18.6'), pad = got('--device', 'ipad air');
  assert.deepEqual([own.slice(1), old.slice(1), pad.slice(1)], [['iPhone-17', 'iOS-26-5'], ['iPhone-16', 'iOS-18-6'], ['iPad-Air-11-inch-M3', 'iOS-26-5']]);
  assert.deepEqual([starts(), new Set([own[0], old[0], pad[0]]).size], [3, 3]);
  assert.deepEqual([got('--ios', '18.6'), got(), got('--device', 'iPad Air 11-inch (M3)'), got('--ios', 'iOS 26.5', '--device', 'iPhone 17')], [old, own, pad, own], 'each still up');
  assert.equal(starts(), 3);
  assert.match(sync(w, 'viewer', ['sims']).out, /iPhone 16, iOS 18\.6; idle .* kept up for ann/);
  // A kind there isn't is said at once, with what there is, before any line.
  for (const [flags, why] of [[['--ios', '19'], /no iOS 19 simulators here\. Installed: iOS 26\.5, iOS 18\.6/], [['--device', 'iPhone SE'], /iOS 26\.5 has no simulator called "iPhone SE"\. It has: iPhone 17 Pro, iPhone 17, iPad Air/],
    [['--device', 'iPhone'], /has 2 simulators whose name starts with "iPhone"/], [['--no-sim', '--fresh'], /--no-sim starts no simulator, so --fresh has nothing to go with/]]) {
    const r = run(...flags); assert.equal(r.code, 2, r.err); assert.match(r.err, why);
  }
  // Scheduled, it asks for the same, and a kind there isn't is said when it's scheduled.
  const later = v => sync(w, 'ann', ['later', 'sim-own', '--in', '2h', '--ios', v, '--device', 'iPhone 16', '-m', 'check how dibs handles this', '--', 'true']);
  assert.match(later('19').err, /no iOS 19 simulators here/);
  assert.equal(later('18.6').code, 0);
  const all = JSON.parse(fs.readFileSync(path.join(w.home, 'later', 'jobs.json'), 'utf8')), j = Object.values(all.jobs || all).find(x => x.ios);
  assert.match(runArgs(j).join(' '), /--ios 18\.6 --device iPhone 16/);
  assert.equal(sync(w, 'ann', ['later', 'cancel', j.id]).code, 0);
  assert.match(sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'test', '--ios', '18.6', '--', 'true']).err, /--ios is about the simulator dibs lends a job: it goes with sim-own, like dibs run sim-own --ios 18\.6/);
});

test('--device without its generation is the newest one; a name that fits different models is not guessed', () => {
  const types = ['iPhone 17', 'iPhone 17 Pro', 'iPhone SE (2nd generation)', 'iPhone SE (3rd generation)', 'iPad mini (6th generation)', 'iPad mini (A17 Pro)', 'iPad Air (5th generation)', 'iPad Air 11-inch (M3)', 'iPad Air 11-inch (M4)', 'iPad Pro 13-inch (M5) (16GB)', 'iPad Pro 13-inch (M5)']
    .map(name => ({ name, identifier: name, productFamily: name.split(' ')[0] }));
  const ctl = { runtimes: () => [{ identifier: 'r27', name: 'iOS 27.3', version: '27.3', supportedDeviceTypes: types }] };
  const pick = device => wanted({ device }, {}, ctl).typeName;
  assert.deepEqual(['iPhone SE', 'ipad mini', 'iPad Air 11-inch', 'iPad Pro 13-inch', 'iPhone 17'].map(pick), ['iPhone SE (3rd generation)', 'iPad mini (A17 Pro)', 'iPad Air 11-inch (M4)', 'iPad Pro 13-inch (M5)', 'iPhone 17']);
  // The config's own version gone, as after an Xcode update: one that's here is still lent.
  assert.equal(wanted({ ios: '27' }, { runtime: 'iOS 27.0' }, ctl).runtimeName, 'iOS 27.3');
  for (const p of [{}, { runtime: 'iOS 27.0' }]) assert.throws(() => inProcess(() => wanted({ ios: '26.5' }, p, ctl)), /no iOS 26\.5 simulators here\. Installed: iOS 27\.3/);
  for (const d of ['iPhone', 'iPad Air', 'iPhone 1']) assert.throws(() => inProcess(() => pick(d)), /simulators whose name starts with/);
});

test('--no-sim: a turn and no simulator, for a script that makes its own; the next start waits for it to settle', t => {
  const w = world(t, { keepUp: '10m' });
  const r = sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--no-sim', '--', 'sh', '-c', 'echo "[$SIM$SIM_NAME]"']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, '[]\n');
  assert.deepEqual(w.read().log, []);
  assert.ok(JSON.parse(fs.readFileSync(path.join(w.home, 'state.json'), 'utf8')).simStart.at > Date.now() - 6e4);
  // A $SIM already set, by a shell or by the run around it, is another job's: the Macs lead's test, 2026-12-30.
  const show = 'echo "[${SIM-unset}|${SIM_NAME-unset}]"', no = ['run', '-m', 'check how dibs handles this', 'sim-own', '--no-sim', '--', 'sh', '-c', show];
  const other = { ...opts(w, 'ann'), env: { ...opts(w, 'ann').env, SIM: THEIRS.udid, SIM_NAME: THEIRS.name } };
  assert.equal(dibs(w.home, no, other).out, '[unset|unset]\n');
  const inside = sync(w, 'ann', ['run', '-m', 'a script with one step of its own', 'sim-own', '--', process.execPath, BIN, ...no]);
  assert.equal(inside.out, '[unset|unset]\n', inside.err);
  const kind = sync(w, 'ann', [...no.slice(0, 6), process.execPath, BIN, 'run', '-m', 'one step of its own', 'sim-own', '--ios', '18.6', '--', 'true']);
  assert.match(kind.err, /the dibs run this is inside has no simulator \(--no-sim\)/);
  // It waits its turn like a start, and holds nobody as one that never comes up.
  const T = Date.now(), one = { id: 1, res: ['sim-own'], who: 'bob', kind: 'run', pid: 1, start: T - 2e4 }, me = { id: 2, res: ['sim-own'], who: 'ann', noSim: true, newSim: true };
  const m = { ...BIG_MAC, memFree: 80 }, ask = l => poolBlock({ leases: [l], queue: [], pool: [] }, me, cfg, new Set(), m, T);
  assert.equal(ask(one).rule, 'simstart');
  assert.equal(ask({ ...one, noSim: true }), null);
});

test('with as many as there may be, nothing is made or deleted for another kind; only the person swaps one', async t => {
  const w = world(t), run = (...a) => sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', ...a, '--', 'sh', '-c', 'echo $SIM_NAME']);
  for (const f of [[], ['--ios', '18.6'], ['--device', 'iPad Air']]) assert.equal(run(...f).code, 0);
  const before = w.read().log.length, no = run('--device', 'iPhone 17 Pro');
  assert.equal(no.code, 2);
  assert.match(no.err, /this Mac keeps 3 simulators and makes no more, and none of them is an iPhone 17 Pro, iOS 26\.5\. It has: iPhone 17, iOS 26\.5; iPhone 16, iOS 18\.6; iPad Air 11-inch \(M3\), iOS 26\.5\. Use one of those/);
  const line = no.err.match(/dibs (sims swap \S+) --device "([^"]+)" --ios (\S+)/);
  assert.equal(w.read().log.length, before, 'said before the line, and nothing was touched');
  // That line, run by an agent and by the person.
  const swap = o => dibs(w.home, [...line[1].split(' '), '--device', line[2], '--ios', line[3]], { ...opts(w, 'ann'), ...o });
  const agent = swap({ env: { ...opts(w, 'ann').env, CLAUDECODE: '1' } });
  assert.equal(agent.code, 2);
  assert.match(agent.err, /only the person at this computer swaps a simulator/);
  const prune = dibs(w.home, ['sims', 'prune'], { ...opts(w, 'ann'), env: { ...opts(w, 'ann').env, CLAUDECODE: '1' } });
  assert.match(prune.err, /only the person at this computer deletes simulators/);
  assert.equal(w.read().devices.filter(d => d.name.startsWith(PREFIX)).length, 3);
  assert.equal(swap().code, 0);
  assert.equal(run('--device', 'iPhone 17 Pro').code, 0);
  assert.equal(w.read().devices.filter(d => d.name.startsWith(PREFIX)).length, 3, 'still three');
  assert.match(sync(w, 'viewer', ['sims', 'swap', 'dibs-pool-9', '--ios', '18.6']).err, /no simulator called dibs-pool-9/);
});

test('more jobs at once than there are simulators: each waits for one, and two are made', async t => {
  const w = world(t, { keepUp: '10m' });
  const jobs = ['ann', 'bob', 'cat', 'dan', 'eve'].map(who => bg(t, w, who, ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'sh', '-c', 'echo $SIM_NAME; sleep 0.4']));
  assert.deepEqual(await Promise.all(jobs.map(j => j.done)), [0, 0, 0, 0, 0], jobs.map(j => j.err).join('\n'));
  const log = w.read().log.map(l => l.split(' ')[0]), n = k => log.filter(x => x === k).length;
  assert.ok(n('create') <= 2, `made ${n('create')}`);
  assert.deepEqual([n('erase'), n('delete')], [0, 0]);
});

test('two let through together for one simulator: the second waits for it, and doesn\'t fail or make another', async t => {
  const w = world(shared(), {}, SIMCTL), one = poolCfg({ max: 1 });
  process.env.DIBS_SIM_TURN = '50';
  t.after(() => { withState(s => { s.pool = []; s.leases = s.leases.filter(l => ![921, 922, 923].includes(l.id)); }); world(shared(), {}, SIMCTL); });
  const lease = (id, who) => { const l = { id, who, kind: 'run', res: ['sim-own'], pid: process.pid, start: Date.now() }; withState(s => { s.leases.push(l); }); return l; };
  const a = lease(921, 'ann'), got = await checkout(a, one);
  let second = null;
  const wait = checkout(lease(922, 'bob'), one).then(d => { second = d; });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(second, null);
  assert.equal(withState(s => s).leases.find(l => l.id === 922).waitsSim, true);
  checkin(a); withState(s => { s.leases = s.leases.filter(l => l.id !== 921); });
  await wait;
  assert.equal(second.udid, got.udid);
  assert.equal(w.read().log.filter(l => l.startsWith('create')).length, 1);
  // Stopped while it waits, it doesn't wait on.
  const third = checkout(lease(923, 'cat'), one);
  withState(s => { s.leases = s.leases.filter(l => l.id !== 923); });
  await assert.rejects(third, /its turn ended while it waited/);
});

test("a simulator whose iOS version is gone gives its place to one that's installed", t => {
  const w = world(t), run = (...a) => sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', ...a, '--', 'true']);
  assert.equal(run('--ios', '18.6').code, 0);
  const raw = w.read(); raw.devices.find(d => d.name.startsWith(PREFIX)).gone = true; fs.writeFileSync(w.file, JSON.stringify(raw));
  const r = run();
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /deleting dibs-pool-1: its iOS version isn't installed anymore/);
  assert.deepEqual(w.read().devices.filter(d => d.name.startsWith(PREFIX)).map(d => d.runtime.split('.').pop()), ['iOS-26-5']);
});

test("a build that names a kept simulator leaves it up; one that started it itself still has it shut down", t => {
  const w = world(t, { keepUp: '10m' }), dev = () => w.read().devices.find(d => d.name === `${PREFIX}1`);
  assert.equal(sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'true']).code, 0);
  assert.equal(sync(w, 'ann', ['run', '-m', 'build for the simulator', 'xcode-build', '--', 'true', `id=${dev().udid}`]).code, 0);
  assert.equal(dev().state, 'Booted');
});

test('with little memory free a simulator is shut down after its job as before', async () => {
  const c = poolCfg({ keepUp: '5m' }), lease = id => withState(s => { const l = { id, res: ['sim-own'], who: 'mem', kind: 'run', pid: process.pid, start: Date.now() }; s.leases.push(l); return l; });
  const turn = async (id, m) => { const l = lease(id); const d = await checkout(l, c); checkin(l, simctl(), m); withState(s => { s.leases = s.leases.filter(x => x.id !== id); }); return simctl().devices().find(x => x.udid === d.udid).state; };
  assert.equal(await turn(701, { memFree: 20 }), 'Shutdown');
  assert.equal(await turn(702, { memFree: 60, vmPressure: 1 }), 'Shutdown');
  assert.equal(await turn(703, { memFree: 60, vmPressure: 0 }), 'Booted');
  withState(s => { dropKept(s); });
});

test('simulators start one at a time, the next once the machine has settled; one still up needs no start', () => {
  const T = Date.now(), m = { ...BIG_MAC, memFree: 80, cores: 12, load: 20 }, none = new Set();
  const job = (id, o) => ({ id, res: ['sim-own'], who: `w${id}`, kind: 'run', pid: 1, start: T - 2e4, ...o });
  const me = { id: 50, res: ['sim-own'], who: 'ann' }, ask = (s, x = me, load = 20) => poolBlock({ queue: [], pool: [], ...s }, x, cfg, none, { ...m, load }, T);
  const v = ask({ leases: [job(1)] });
  assert.deepEqual([v.rule, v.ahead.id], ['simstart', 1], 'granted, not up yet: also before it has claimed a device');
  const up = { leases: [job(1)], pool: [{ name: 'a', udid: 'A', res: 'sim-own', lease: 1, who: 'w1', booted: true }] };
  assert.equal(ask(up), null, 'up: the next may start');
  assert.equal(ask({ leases: [job(1, { start: T - 7 * 6e4 })] }), null, 'one that never came up holds nobody for good');
  assert.equal(ask({ leases: [job(1, { covered: ['sim-own'] })] }), null, 'a run under a hold starts nothing');
  // Just started, and the load is high.
  const after = (ago, load = 10) => ({ ...up, simStart: { at: T - ago, load } });
  const wait = ask(after(3e4), me, 400);
  assert.deepEqual([wait.rule, wait.by], ['simstart', T - 3e4 + SETTLE]);
  assert.equal(ask(after(3e4), me, 23), null, 'under twice the cores');
  assert.equal(ask(after(3e4, 60), me, 55), null, 'no busier than before the start');
  // The last job is over and nothing runs: its start still has to settle (the Macs lead's test, 2026-12-30).
  assert.equal(ask({ leases: [], simStart: { at: T - 16e3, load: 6 } }, me, 402).rule, 'simstart');
  assert.equal(ask({ leases: [] }, me, 402), null, 'no start lately: other work makes it busy');
  // A start in the middle of that (urgent, or past the limit) doesn't raise the bar for the next.
  const mac = load => ({ load, cores: 12 }), first = noteStart(undefined, mac(6), T);
  assert.equal(first.load, 6);
  const second = noteStart(first, mac(402), T + 6e4);
  assert.deepEqual(second, { at: T + 6e4, load: 6 });
  assert.equal(noteStart(second, mac(20), T + 12e4).load, 20, 'settled: the load it starts from now');
  assert.equal(noteStart(second, { ...mac(250), busy: 1.3 }, T + 12e4).load, 1.3, 'an old load average is no bar to come back to');
  assert.equal(noteStart(first, mac(50), T + 2 * SETTLE).load, 50, 'long after, that load is other work');
  assert.equal(ask(after(SETTLE + 1), me, 400), null, 'never longer than that');
  // The load average trails the work by minutes: 250 with 1 core in use. The cores say when the start is over.
  const cores = busy => poolBlock({ queue: [], ...after(6e4, 6) }, me, cfg, none, { ...m, load: 250, busy }, T);
  assert.match(cores(11.8).why, /12 of 12 cores busy/);
  assert.equal(cores(9.5).rule, 'simstart', 'a dip is not the end of it');
  assert.equal(cores(1.3), null);
  assert.equal(ask(after(3e4), { ...me, prio: 'urgent' }, 400), null);
  // Ann's own is still up.
  const kept = { leases: [job(1)], pool: [{ name: 'b', udid: 'B', res: 'sim-own', lease: null, booted: true, upUntil: T + 6e4, lastWho: 'ann' }] };
  assert.equal(ask(kept), null);
  assert.equal(ask(kept, { ...me, who: 'bob' }).rule, 'simstart');
  assert.equal(ask(kept, { ...me, simKind: 'T|R' }).rule, 'simstart', 'another kind than the one that is up');
  assert.equal(ask(kept, { ...me, newSim: true }).rule, 'simstart', '--fresh starts it again');
  // Two jobs of hers at once: only the first has it. The second started another 90 s after the last (the MacBook, 2026-12-30).
  const taken = { ...kept, leases: [job(2, { who: 'ann' })] };
  assert.equal(ask(taken).rule, 'simstart');
  taken.pool = [{ ...kept.pool[0], lease: 2, who: 'ann', upUntil: undefined }, { ...kept.pool[0], name: 'c', udid: 'C' }];
  assert.equal(ask(taken), null, 'the first has its own now, and another of hers is up');
});

test('the apps to close are read from the list of what runs in the simulator', () => {
  const list = '4711\t0\tUIKitApplication:com.example.Notes[9a3c][rb-legacy]\n4712\t0\tUIKitApplication:com.example.NotesUITests.xctrunner[11][rb-legacy]\n88\t0\tcom.apple.SpringBoard\n4711\t0\tUIKitApplication:com.example.Notes[9a3c][rb-legacy]\n';
  assert.deepEqual(openApps(list), ['com.example.Notes', 'com.example.NotesUITests.xctrunner']);
});

test('two runs at once get two devices', async t => {
  const w = world(t);
  const dir = tmp(t);
  // Each says which device it got, then waits until both have one.
  const job = ['sh', '-c', `touch '${dir}'/$SIM_NAME; while [ ! -e '${dir}'/go ]; do sleep 0.05; done`];
  const runs = [bg(t, w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', ...job]), bg(t, w, 'bob', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', ...job])];
  await until(() => fs.readdirSync(dir).length === 2).catch(e => { throw new Error(`${e.message}\nann: ${runs[0].err}\nbob: ${runs[1].err}`); });
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${PREFIX}1`, `${PREFIX}2`]);
  fs.writeFileSync(path.join(dir, 'go'), '');
  assert.deepEqual(await Promise.all(runs.map(r => r.done)), [0, 0]);
});

test('--mem on a sim-own run adds the simulator to the memory handed out', async t => {
  const w = world(t);
  bg(t, w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--mem', '1G', '--', 'sleep', '30']);
  await until(() => held(w).length === 1);
  assert.equal(held(w)[0].mem, 3 * G);
});

test('kill -9 on dibs: the next state read shuts its simulator down', async t => {
  const w = world(t);
  const p = bg(t, w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'sleep', '30']);
  await until(() => w.read().devices.some(d => d.name === `${PREFIX}1` && d.state === 'Booted'));
  process.kill(p.pid, 'SIGKILL');
  await p.done;
  assert.equal(pool(w).devices[0].lease, null);   // any state read
  await until(() => w.read().devices.find(d => d.name === `${PREFIX}1`).state === 'Shutdown');
  assert.equal(w.read().devices.find(d => d.udid === THEIRS.udid).state, 'Booted');
});

test('a simulator that will not boot: the command does not run and the lease is given back', t => {
  const w = world(t, { failBoot: true });
  const r = sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'sh', '-c', 'echo ran']);
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  assert.match(r.err, /couldn't get dibs-pool-1 ready: Unable to boot device\. Your command did not run/);
  assert.equal(held(w).length, 0);
  assert.equal(pool(w).devices[0].lease, null);
});

test('a hold boots one device and says which; release shuts it down', t => {
  const w = world(t);
  const h = sync(w, 'ann', ['hold', '-m', 'check how dibs handles this', 'sim-own', '--for', '5m']);
  assert.equal(h.code, 0, h.err);
  const dev = w.read().devices.find(d => d.name === `${PREFIX}1`);
  assert.match(h.out, new RegExp(`Your simulator: ${PREFIX}1, udid ${dev.udid}`));
  assert.equal(w.read().devices.find(d => d.udid === dev.udid).state, 'Booted');
  assert.equal(sync(w, 'ann', ['release', 'sim-own']).code, 0);
  assert.equal(w.read().devices.find(d => d.udid === dev.udid).state, 'Shutdown');
  assert.equal(pool(w).devices[0].lease, null);
});

test("sims prune deletes idle pool devices only, never anyone else's", async t => {
  const w = world(t);
  // A stray pool device this dibs made but the state file lost, one another dibs
  // on this Mac made (another DIBS_HOME), and one that only looks like a pool name.
  const raw = w.read();
  raw.devices.push({ udid: 'STRAY-1', name: `${PREFIX}7`, state: 'Shutdown', runtime: 'R', type: 'T', size: G });
  raw.devices.push({ udid: 'OTHER-1', name: `${PREFIX}8`, state: 'Booted', runtime: 'R', type: 'T', size: G });
  raw.devices.push({ udid: 'LOOKALIKE', name: 'dibs-poolside', state: 'Shutdown', runtime: 'R', type: 'T', size: G });
  fs.writeFileSync(w.file, JSON.stringify(raw));
  fs.mkdirSync(w.home, { recursive: true });
  fs.writeFileSync(path.join(w.home, 'pool-made'), 'STRAY-1\n');
  assert.equal(sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'true']).code, 0);
  const busy = bg(t, w, 'bob', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'sleep', '30']);
  await until(() => pool(w).devices.some(d => d.lease));
  const list = sync(w, 'viewer', ['sims']).out;
  assert.match(list, /sim-own: 1 in use, at most \d at once/);
  assert.match(list, /dibs-pool-7 .* not tracked/);
  assert.match(list, /dibs-pool-8 .* not made by this dibs .*prune leaves it alone/);
  const r = sync(w, 'viewer', ['sims', 'prune']);
  assert.equal(r.code, 0, r.err);
  const names = w.read().devices.map(d => d.name).sort();
  assert.ok(!names.includes(`${PREFIX}7`));
  assert.ok(names.includes('iPhone 17 Pro') && names.includes('dibs-poolside'), 'devices dibs did not name stay');
  assert.ok(names.includes(`${PREFIX}8`), "another dibs's device stays");
  assert.equal(names.filter(n => n.startsWith(PREFIX)).length, 2, 'the busy one stays, with the other dibs\'s');
  assert.match(r.out, /kept dibs-pool-\d: in use/);
  busy.kill('SIGTERM');
  await busy.done;
});

test("a fresh dibs never takes over another dibs's pool device of the same name", t => {
  const w = world(t);
  const raw = w.read();
  const type = RUNTIMES[1].supportedDeviceTypes[1].identifier;
  raw.devices.push({ udid: 'OTHER-1', name: `${PREFIX}1`, state: 'Booted', runtime: RUNTIMES[1].identifier, type, size: G });
  fs.writeFileSync(w.file, JSON.stringify(raw));
  const r = sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'sh', '-c', 'echo "$SIM"']);
  assert.equal(r.code, 0, r.err);
  assert.notEqual(r.out.trim(), 'OTHER-1');
  assert.ok(!w.read().log.some(l => l.includes('OTHER-1')), 'the other dibs\'s device was never touched');
  assert.equal(w.read().devices.find(d => d.udid === 'OTHER-1').state, 'Booted');
});

// On 2026-11-27 an agent ran xcodebuild test -destination name=dibs-pool-1 under sim, not
// sim-own: xcodebuild booted the pool's device, and nothing shut it down after.
test('a pool simulator a sim run names is shut down when the run ends', t => {
  const w = world(t);
  assert.equal(sync(w, 'ann', ['run', '-m', 'check how dibs handles this', 'sim-own', '--', 'true']).code, 0);
  // Boots the device it names, as xcodebuild does with -destination name=dibs-pool-1.
  const boot = `const fs=require('fs');const w=JSON.parse(fs.readFileSync(process.argv[1]));w.devices.find(d=>d.name===process.argv[2]).state='Booted';fs.writeFileSync(process.argv[1],JSON.stringify(w))`;
  const r = sync(w, 'bob', ['run', '-m', 'run the app tests on the pool simulator', 'sim', '--', process.execPath, '-e', boot, w.file, `${PREFIX}1`]);
  assert.equal(r.code, 0, r.err);
  assert.equal(w.read().devices.find(d => d.name === `${PREFIX}1`).state, 'Shutdown');
  assert.equal(w.read().devices.find(d => d.udid === THEIRS.udid).state, 'Booted', 'a simulator dibs did not make stays booted');
});

test('a nearly full disk never costs a simulator: erasing one only has the next job write it all again', async () => {
  const { clean } = await import('../src/diskwarn.mjs');
  const ctl = simctl(), idle = ctl.create(`${PREFIX}31`, 'T', 'R');
  await ctl.boot(idle); ctl.shutdown(idle);
  withState(s => { s.pool = [{ name: `${PREFIX}31`, udid: idle, res: 'sim-own', lease: null, lastWho: 'ann', lastUsed: Date.now() - 3600e3, booted: false }]; });
  const r = await clean();
  assert.ok(ctl.devices().find(d => d.udid === idle).size > G);
  assert.ok(!r.steps.some(x => /simulator/.test(x.label)));
  withState(s => { s.pool = []; });
});
