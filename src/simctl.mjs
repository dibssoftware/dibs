// The few simctl calls the simulator pool makes, behind one small interface so
// tests can swap in a fake.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BOOT_LIMIT = 5 * 6e4;   // a boot that hasn't finished by now isn't going to

// The real one: a job's own xcrun refuses to make a simulator (src/newsim.mjs), and a dibs inside it may have to.
const XCRUN = fs.existsSync('/usr/bin/xcrun') ? '/usr/bin/xcrun' : 'xcrun';
function xc(args, timeout = 6e4) {
  return execFileSync(XCRUN, ['simctl', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 64 * 1024 ** 2 });
}
const quiet = (args, timeout) => { try { xc(args, timeout); return true; } catch { return false; } };

// Devices from `simctl list -j devices`, flattened: { udid, name, state, runtime, type, size }.
const flat = byRuntime => Object.entries(byRuntime).flatMap(([runtime, list]) => list.map(d =>
  ({ udid: d.udid, name: d.name, state: d.state, runtime, type: d.deviceTypeIdentifier, size: d.dataPathSize ?? null, data: d.dataPath ?? null, ...(d.isAvailable === false && { gone: true }) })));

const started = udid => new Promise((res, rej) => {
  const p = spawn(XCRUN, ['simctl', 'bootstatus', udid, '-b'], { stdio: ['ignore', 'ignore', 'pipe'] });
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
  const p = spawn(XCRUN, ['simctl', ...args], { stdio: 'ignore', timeout: SCAN_LIMIT, killSignal: 'SIGKILL' });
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

// The apps somebody put on a simulator, from simctl listapps, which answers in an old plist style.
export const userApps = list => String(list).split(/^    (?=\S[^\n]* =\s+\{$)/m).filter(b => /^\s+ApplicationType = User;/m.test(b)).map(b => b.match(/^"?([\w.-]+)"? =/)?.[1]).filter(Boolean);
// What an erase was for, without one: an erased simulator sets up its own copy of iOS again at its next start, and
// that wrote about 8 GB each time. The keychain stays as it is, like photos, contacts and files
// a test put in Apple's own apps.
export const resets = udid => [['privacy', udid, 'reset', 'all'], ['ui', udid, 'appearance', 'light'], ['ui', udid, 'content_size', 'large'],
  ['ui', udid, 'increase_contrast', 'disabled'], ['status_bar', udid, 'clear'], ['location', udid, 'clear']];
// left: what couldn't be taken off. The simulator has to be up.
async function clean(udid) {
  const left = [];
  try { for (const app of userApps(xc(['listapps', udid]))) if (!quiet(['uninstall', udid, app])) left.push(app); } catch { left.push('its apps'); }
  for (const args of resets(udid)) quiet(args, SCAN_LIMIT);
  return { left };
}

// Every start leaves about 158 MB of Apple's wallpapers behind, and since nothing is erased they'd pile up: four
// simulators held 62 GB on one MacBook (2026-12-27). Past WALLPAPERS they go, while the simulator is closed; iOS
// makes the ones it shows again. Only that one folder, inside that simulator.
const WALLPAPERS = 2 * 1024 ** 3, STORE = 'PRBPosterExtensionDataStore';
const weigh = dir => { let n = 0; for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) n += fs.lstatSync(path.join(e.parentPath, e.name)).size; return n; };
export function trim(data, limit = WALLPAPERS) {
  let freed = 0;
  try {
    const lib = path.join(data, 'Library'), dirs = [lib, ...fs.readdirSync(lib, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(lib, e.name))].map(d => path.join(d, STORE));
    for (const d of dirs) if (fs.existsSync(d)) { const n = weigh(d); if (n > limit) { fs.rmSync(d, { recursive: true, force: true }); freed += n; } }
  } catch {}
  return freed;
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
  shutdownLater: udid => { try { spawn(XCRUN, ['simctl', 'shutdown', udid], { stdio: 'ignore', detached: true }).unref(); } catch {} },
  tidy,
  state: udid => devState(real, udid),   // null when simctl doesn't say
  // One look at the state once a kept simulator's time is up, which shuts it down (src/simpool.mjs reapPool):
  // on a Mac with nothing else going, no other dibs would come by. A sleeping sh, not a node, for those minutes.
  later: wait => { try { spawn('sh', ['-c', 'sleep "$1"; exec "$2" "$3" _reap', 'sh', String(Math.ceil(wait / 1000)), process.execPath, DIBS], { stdio: 'ignore', detached: true }).unref(); } catch {} },
  clean,
  trim,
  remove: udid => { xc(['delete', udid]); },
};

const devState = (ctl, udid) => { try { return ctl.devices().find(d => d.udid === udid)?.state ?? null; } catch { return null; } };

// Tests point DIBS_FAKE_SIMCTL at a JSON file that plays CoreSimulator; the
// fake that reads it lives in test/, loaded only then.
const fake = process.env.DIBS_FAKE_SIMCTL ? (await import('../test/fake-simctl.mjs')).fakeSimctl : null;
export const simctl = () => (fake ? fake(process.env.DIBS_FAKE_SIMCTL) : real);
