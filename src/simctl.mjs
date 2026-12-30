// The few simctl calls the simulator pool makes, behind one small interface so
// tests can swap in a fake.
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BOOT_LIMIT = 5 * 6e4;   // a boot that hasn't finished by now isn't going to

function xc(args, timeout = 6e4) {
  return execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 64 * 1024 ** 2 });
}
const quiet = (args, timeout) => { try { xc(args, timeout); return true; } catch { return false; } };

// Devices from `simctl list -j devices`, flattened: { udid, name, state, runtime, type, size }.
const flat = byRuntime => Object.entries(byRuntime).flatMap(([runtime, list]) => list.map(d =>
  ({ udid: d.udid, name: d.name, state: d.state, runtime, type: d.deviceTypeIdentifier, size: d.dataPathSize ?? null })));

const started = udid => new Promise((res, rej) => {
  const p = spawn('xcrun', ['simctl', 'bootstatus', udid, '-b'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  p.stderr.on('data', d => (err += d));
  const t = setTimeout(() => p.kill('SIGKILL'), BOOT_LIMIT);
  p.on('error', e => { clearTimeout(t); rej(e); });
  p.on('exit', code => { clearTimeout(t); code === 0 ? res() : rej(new Error(err.trim().split('\n').pop() || `simctl bootstatus exited ${code}`)); });
});

// A new or erased simulator sets Apple's photo scanner on its sample pictures: on 2026-12-30 one iOS 26.5
// simulator kept about 6 of the MacBook's 12 cores busy with it. No job but one that tests photos needs it, so
// it's stopped once the simulator is up. bootout, not disable: that would be remembered, and the next job that
// does want it would find it off. It runs inside the simulator (simctl spawn <udid>), never on the Mac, whose own
// mediaanalysisd looks after the person's photos.
const SCANNERS = ['com.apple.mediaanalysisd', 'com.apple.photoanalysisd'];
const SCAN_LIMIT = 10e3;
export const stopScans = udid => SCANNERS.map(s => ['spawn', udid, 'launchctl', 'bootout', `system/${s}`]);
// It answers with an error when there's nothing to stop. Whatever happens, the job starts.
const calm = udid => Promise.all(stopScans(udid).map(args => new Promise(res => {
  const p = spawn('xcrun', ['simctl', ...args], { stdio: 'ignore', timeout: SCAN_LIMIT, killSignal: 'SIGKILL' });
  p.on('error', res); p.on('exit', res);
})));

// What a restart would have ended, for a simulator that stays up between two jobs: the apps still open and a made-up
// status bar. False when it can't be done, and then it's shut down as before.
const APP = /UIKitApplication:([\w.-]+)/g;
export const openApps = list => [...new Set([...String(list).matchAll(APP)].map(m => m[1]))];
const DIBS = fileURLToPath(new URL('../bin/dibs.mjs', import.meta.url));
function tidy(udid) {
  try {
    for (const app of openApps(xc(['spawn', udid, 'launchctl', 'list'], SCAN_LIMIT))) quiet(['terminate', udid, app], SCAN_LIMIT);
    return quiet(['status_bar', udid, 'clear'], SCAN_LIMIT);
  } catch { return false; }
}

const real = {
  runtimes: () => JSON.parse(xc(['list', '-j', 'runtimes'])).runtimes,
  devices: () => flat(JSON.parse(xc(['list', '-j', 'devices'])).devices),
  create: (name, type, runtime) => xc(['create', name, type, runtime]).trim(),
  // Boot and wait until the device is usable. Already booted is fine. photos: leave Apple's photo scanner on.
  boot: async (udid, { photos = false } = {}) => {
    await started(udid);
    if (!photos) await calm(udid);
  },
  // True once the device is shut down, including when it already was.
  shutdown: udid => quiet(['shutdown', udid]) || devState(real, udid) !== 'Booted',
  // For cleanup inside the state lock: start the shutdown and don't wait.
  shutdownLater: udid => { try { spawn('xcrun', ['simctl', 'shutdown', udid], { stdio: 'ignore', detached: true }).unref(); } catch {} },
  tidy,
  state: udid => devState(real, udid),   // null when simctl doesn't say
  // One look at the state once a kept simulator's time is up, which shuts it down (src/simpool.mjs reapPool):
  // on a Mac with nothing else going, no other dibs would come by. A sleeping sh, not a node, for those minutes.
  later: wait => { try { spawn('sh', ['-c', 'sleep "$1"; exec "$2" "$3" _reap', 'sh', String(Math.ceil(wait / 1000)), process.execPath, DIBS], { stdio: 'ignore', detached: true }).unref(); } catch {} },
  erase: udid => { xc(['erase', udid]); },
  remove: udid => { xc(['delete', udid]); },
};

const devState = (ctl, udid) => { try { return ctl.devices().find(d => d.udid === udid)?.state ?? null; } catch { return null; } };

// Tests point DIBS_FAKE_SIMCTL at a JSON file that plays CoreSimulator; the
// fake that reads it lives in test/, loaded only then.
const fake = process.env.DIBS_FAKE_SIMCTL ? (await import('../test/fake-simctl.mjs')).fakeSimctl : null;
export const simctl = () => (fake ? fake(process.env.DIBS_FAKE_SIMCTL) : real);
