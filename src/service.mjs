// The processes under dibs on (src/on.mjs), kept running across logins and reboots. A person never needs
// their names: dibs on, connect and open start what's needed. dibs service is for looking under the hood. launchd on macOS, systemd --user on
// Linux, Task Scheduler on Windows.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME } from './config.mjs';
import { OS } from './platform.mjs';
import { makeAlive } from './proc.mjs';
import { runtimes } from './platform.mjs';
import { die, sleepSync } from './util.mjs';
import { logChange } from './owner.mjs';
import { unpatched } from './nodecheck.mjs';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dibs.mjs');
const VERSION_FILE = path.join(path.dirname(BIN), '..', 'src', 'version.mjs');
const KINDS = {
  serve:    { args: ['serve'],               what: 'the coordinator for your machines' },
  worker:   { args: ['worker'],              what: 'takes jobs from the coordinator' },
  throttle: { args: ['throttle', '--watch'], what: 'moves hot work outside dibs to background priority' },
  web:      { args: ['web'],                 what: 'the page and MCP server showing your agents\' work' },
  relay:    { args: ['relay'],               what: 'reach the page from any browser through the encrypted relay (dibs pair --remote)' },
  guard:    { args: ['guard', 'serve'],      what: 'answers the Claude Code hook without starting Node for every tool call' },
};
// Things started by hand before the service existed; stopped so the service can take over.
const PIDFILES = { worker: 'worker.pid', throttle: 'cool.pid', guard: 'guard.pid' };

const label = k => `dev.dibs.${k}`;
// DIBS_LAUNCH_AGENTS and DIBS_LAUNCHCTL stand in for ~/Library/LaunchAgents and launchctl in tests.
const plist = k => path.join(process.env.DIBS_LAUNCH_AGENTS || path.join(os.homedir(), 'Library', 'LaunchAgents'), `${label(k)}.plist`);
const LAUNCHCTL = process.env.DIBS_LAUNCHCTL || 'launchctl';
const unit = k => path.join(process.env.DIBS_LAUNCH_AGENTS || path.join(os.homedir(), '.config', 'systemd', 'user'), `dibs-${k}.service`);
// The guard service's output can't go in guard.log: that's the hook's own error
// log, which the alerts read as hook failures (src/alerts.mjs readHook).
const LOGS = { guard: 'guard-service.log' };
export const logName = k => LOGS[k] || `${k}.log`;
const logFile = k => path.join(HOME, logName(k));
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return e.stdout || ''; } };
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const uid = () => process.getuid?.() ?? 0;

function env() {
  const e = { PATH: process.env.PATH, HOME: os.homedir() };
  if (process.env.DIBS_HOME) e.DIBS_HOME = process.env.DIBS_HOME;
  return e;
}

function stopManual(k) {
  try {
    const pid = Number(fs.readFileSync(path.join(HOME, PIDFILES[k]), 'utf8'));
    if (pid && makeAlive([pid])(pid)) { process.kill(pid, 'SIGTERM'); console.log(`  stopped the ${k} started by hand (pid ${pid})`); }
  } catch {}
}

// The Node a service should start by: a link that follows upgrades, not the
// versioned folder this Node runs from. On 2026-10-21 `brew upgrade` replaced
// Cellar/node/25.9.0_2 with 26.12.0, and at the next release all three services
// failed to start again (EX_CONFIG). Homebrew's opt/node link, then the bin link, when
// either is this same Node; any other Node as it is.
const LINKS = ['/opt/homebrew/opt/node/bin/node', '/opt/homebrew/bin/node', '/usr/local/opt/node/bin/node', '/usr/local/bin/node'];
export function stableNode(exec = process.execPath, links = LINKS) {
  if (!/\/Cellar\//.test(exec)) return exec;
  let real = exec;
  try { real = fs.realpathSync(exec); } catch {}
  for (const l of links) { try { if (fs.realpathSync(l) === real) return l; } catch {} }
  return exec;
}

// launchctl bootout returns before the service is gone, and a bootstrap then
// fails with "5: Input/output error": on 2026-10-22 reinstalling the services
// left the worker and the throttle down. So wait for it to go (UNLOAD_WAIT at
// most), and try the bootstrap again a few times.
const UNLOAD_WAIT = 10e3, BOOT_TRIES = 5;
const loaded = k => { try { execFileSync(LAUNCHCTL, ['print', `gui/${uid()}/${label(k)}`], { stdio: 'ignore' }); return true; } catch { return false; } };
function unload(k) {
  if (!loaded(k)) return;
  sh(LAUNCHCTL, ['bootout', `gui/${uid()}/${label(k)}`]);
  for (const t0 = Date.now(); loaded(k) && Date.now() - t0 < UNLOAD_WAIT;) sleepSync(200);
}
function bootstrap(k) {
  for (let i = 1; ; i++) {
    try { execFileSync(LAUNCHCTL, ['bootstrap', `gui/${uid()}`, plist(k)], { stdio: ['ignore', 'pipe', 'pipe'] }); return; }
    catch (e) { if (i >= BOOT_TRIES) throw new Error(`launchctl couldn't load ${label(k)}: ${String(e.stderr || e.message).trim()}. Try again: dibs service install ${k}`); }
    sleepSync(1000);
  }
}

// A dibs with a home of its own (a test's, a second copy) must not put itself in the person's login items.
export const canInstall = () => !process.env.DIBS_HOME || !!process.env.DIBS_LAUNCH_AGENTS;
export const installedKinds = () => Object.keys(KINDS).filter(k => state(k) !== 'not installed');
// An upgrade swaps the files and leaves the running services on the old code: one that started before
// this dibs was put here is out of date. The file's change time, since archives carry their own mtime.
function outdated(k) {
  const pid = OS === 'macos' ? sh(LAUNCHCTL, ['print', `gui/${uid()}/${label(k)}`]).match(/\bpid = (\d+)/)?.[1]
    : OS === 'linux' ? sh('systemctl', ['--user', 'show', '-p', 'MainPID', '--value', `dibs-${k}.service`]).trim() : null;
  if (!Number(pid)) return false;
  try { return Date.now() - runtimes([Number(pid)]).get(Number(pid)).age < fs.statSync(VERSION_FILE).ctimeMs - 1000; } catch { return false; }
}
// The same from the inside, for an update that doesn't run dibs on: npm, a git checkout, DIBS_NO_ON. A part of
// dibs that finds another version on disk leaves, and launchd or systemd starts that one. On 2026-12-27 a
// throttle watcher two days old wrote the alerts its own way over the new version's every 15 s, and the
// person's page listed 89 problems instead of 2. Seen twice before it leaves, so never onto half an install.
// Only one the system keeps running: by hand, or on Windows, nothing would start it again. The worker and the
// coordinator, which other agents' jobs run through, leave at a moment that loses none (worker.mjs, serve.mjs): until
// 0.0.212 they never did, and on 2026-12-30 a coordinator five days old didn't know the flags an agent sent.
const RENEW_EVERY = Number(process.env.DIBS_RENEW_EVERY) || 5000;
const keptUp = k => (OS === 'macos' ? process.env.XPC_SERVICE_NAME === label(k) : OS === 'linux' && Number(process.env.SYSTEMD_EXEC_PID) === process.pid);
export function updated(k) {
  if (!keptUp(k)) return () => false;
  const read = () => { try { return fs.readFileSync(VERSION_FILE, 'utf8'); } catch { return null; } };
  const mine = read();
  let seen = null, at = 0;
  return () => {
    const is = read();
    if (is !== seen) { seen = is; at = Date.now(); return false; }
    return !!is && is !== mine && Date.now() - at >= RENEW_EVERY / 2;
  };
}
export function renew(k, leave = () => process.exit(0), calm = () => true) {
  if (!keptUp(k)) return;
  const newer = updated(k);
  const timer = setInterval(() => {
    if (!newer() || !calm()) return;
    clearInterval(timer);
    console.log(`${new Date().toISOString()} dibs was updated: leaving, so the new version takes over`); leave();
  }, RENEW_EVERY);
  timer.unref();
}
export const notReady = kinds => kinds.filter(k => !/^(running|active|Running)/.test(state(k)) || outdated(k));
// Starts those that aren't running, or run an older dibs, and says which it had to. Throws when the
// system won't have them (no systemd for this user, a task Windows keeps for administrators).
export function ensureServices(kinds) {
  const down = notReady(kinds);
  for (const k of down) install(k, { quiet: true });
  return down;
}

// The words a system gave for refusing, for the person.
const run = (cmd, args, quiet) => { try { execFileSync(cmd, args, { stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit' }); } catch (e) { throw new Error(String(e.stderr || e.message).trim().split('\n')[0]); } };

function install(k, { quiet = false } = {}) {
  const argv = [stableNode(), BIN, ...KINDS[k].args];
  fs.mkdirSync(HOME, { recursive: true });
  // Out of launchd first, so the pidfile's process (if any is left) was started by hand.
  if (OS === 'macos') unload(k);
  if (PIDFILES[k]) stopManual(k);
  if (OS === 'macos') {
    // Jobs a worker runs inherit its scheduling class, so it can't be Background.
    const type = { serve: 'Standard', worker: 'Interactive', throttle: 'Background', web: 'Standard', relay: 'Standard', guard: 'Interactive' }[k];
    fs.mkdirSync(path.dirname(plist(k)), { recursive: true });
    fs.writeFileSync(plist(k), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label(k)}</string>
  <key>ProgramArguments</key>
  <array>${argv.map(a => `<string>${esc(a)}</string>`).join('')}</array>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries(env()).map(([a, b]) => `<key>${esc(a)}</key><string>${esc(b)}</string>`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>${type}</string>
  <key>StandardOutPath</key><string>${esc(logFile(k))}</string>
  <key>StandardErrorPath</key><string>${esc(logFile(k))}</string>
</dict>
</plist>
`);
    bootstrap(k);
  } else if (OS === 'linux') {
    fs.mkdirSync(path.dirname(unit(k)), { recursive: true });
    const q = a => `"${String(a).replace(/(["\\$`])/g, '\\$1')}"`;
    fs.writeFileSync(unit(k), `[Unit]
Description=dibs ${k}: ${KINDS[k].what}

[Service]
ExecStart=${argv.map(q).join(' ')}
${Object.entries(env()).map(([a, b]) => `Environment=${q(`${a}=${b}`)}`).join('\n')}
Restart=always
RestartSec=10
StandardOutput=append:${logFile(k)}
StandardError=append:${logFile(k)}

[Install]
WantedBy=default.target
`);
    run('systemctl', ['--user', 'daemon-reload'], quiet);
    run('systemctl', ['--user', 'enable', `dibs-${k}.service`], quiet);
    run('systemctl', ['--user', 'restart', `dibs-${k}.service`], quiet);
    if (!quiet) console.log(`  to keep it running while you're logged out: loginctl enable-linger ${os.userInfo().username}`);
  } else {
    const cmd = `cmd /c ""${argv[0]}" "${argv[1]}" ${KINDS[k].args.join(' ')} >> "${logFile(k)}" 2>&1"`;
    run('schtasks', ['/Create', '/F', '/SC', 'ONLOGON', '/TN', `dibs ${k}`, '/TR', cmd], quiet);
    run('schtasks', ['/Run', '/TN', `dibs ${k}`], quiet);
  }
  if (!quiet) console.log(`installed dibs ${k}: ${KINDS[k].what}. Log: ${logFile(k)}`);
}

function remove(k, { quiet = false } = {}) {
  let had = false;
  if (OS === 'macos') {
    sh(LAUNCHCTL, ['bootout', `gui/${uid()}/${label(k)}`]);
    if (fs.existsSync(plist(k))) { fs.rmSync(plist(k)); had = true; }
  } else if (OS === 'linux') {
    sh('systemctl', ['--user', 'disable', '--now', `dibs-${k}.service`]);
    if (fs.existsSync(unit(k))) { fs.rmSync(unit(k)); had = true; sh('systemctl', ['--user', 'daemon-reload']); }
  } else {
    sh('schtasks', ['/End', '/TN', `dibs ${k}`]);
    had = sh('schtasks', ['/Delete', '/F', '/TN', `dibs ${k}`]).length > 0;
  }
  if (!quiet) console.log(had ? `removed dibs ${k}` : `dibs ${k} wasn't installed`);
}

// Out of launchd or systemd, and one started by hand stopped too (dibs leave). One that
// isn't installed is left alone: nothing to take out, and nothing touched that dibs didn't put there.
export function removeService(k, o) {
  if (PIDFILES[k]) stopManual(k);
  if (state(k) !== 'not installed') remove(k, o);
}

// Each installed service for the alerts (src/alerts.mjs): whether it runs, how
// many times launchd has started it, and how it last exited. Not installed: left out.
export function serviceHealth() {
  const out = {};
  for (const k of Object.keys(KINDS)) {
    if (OS === 'macos') {
      if (!fs.existsSync(plist(k))) continue;
      const txt = sh(LAUNCHCTL, ['print', `gui/${uid()}/${label(k)}`]);
      const exit = txt.match(/last exit code = (-?\d+)/)?.[1];
      out[k] = { what: KINDS[k].what, running: /\bpid = \d+/.test(txt), runs: Number(txt.match(/\bruns = (\d+)/)?.[1] || 0), exit: exit == null ? null : Number(exit) };
    } else if (OS === 'linux') {
      if (!fs.existsSync(unit(k))) continue;
      out[k] = { what: KINDS[k].what, running: sh('systemctl', ['--user', 'is-active', `dibs-${k}.service`]).trim() === 'active', runs: 0, exit: null };
    }
  }
  return out;
}

function state(k) {
  if (OS === 'macos') {
    if (!fs.existsSync(plist(k))) return 'not installed';
    const out = sh(LAUNCHCTL, ['print', `gui/${uid()}/${label(k)}`]);
    const pid = out.match(/\bpid = (\d+)/)?.[1];
    return pid ? `running (pid ${pid})` : `installed, not running${out.match(/last exit code = (.*)/) ? ` (last exit ${out.match(/last exit code = (.*)/)[1].trim()})` : ''}`;
  }
  if (OS === 'linux') {
    if (!fs.existsSync(unit(k))) return 'not installed';
    return sh('systemctl', ['--user', 'is-active', `dibs-${k}.service`]).trim() || 'unknown';
  }
  const out = sh('schtasks', ['/Query', '/TN', `dibs ${k}`, '/FO', 'LIST']);
  return out ? (out.match(/Status:\s*(.*)/)?.[1]?.trim() || 'installed') : 'not installed';
}

const relayStatus = async () => { try { return (await import('./relay.mjs')).statusLine(); } catch { return null; } };

// dibs service install|remove|status [serve] [worker] [throttle] [web] [relay]
// What dibs service status says, as data, for dibs web.
export function servicesJson() {
  return Object.entries(KINDS).map(([name, k]) => ({ name, state: state(name), what: k.what }));
}

export async function service(args) {
  const [action = 'status', ...rest] = args.filter(a => !a.startsWith('-'));
  const kinds = rest.length ? rest : action === 'status' ? Object.keys(KINDS) : [];
  for (const k of kinds) if (!KINDS[k]) die(`no service called ${k}. Services: ${Object.keys(KINDS).join(', ')}`);
  if (action === 'status') {
    for (const k of kinds) console.log(`${k.padEnd(9)} ${state(k).padEnd(28)} ${KINDS[k].what}`);
    // The relay's own view: connected or not, since when, how many devices.
    if (kinds.includes('relay')) { const s = await relayStatus(); if (s) console.log(`          relay: ${s}`); }
    return;
  }
  if (!kinds.length) die(`which? dibs service ${action} serve|worker|throttle|web|relay|guard   (several at once is fine)`);
  // A service runs for weeks and listens on the network: not on a Node with a known hole.
  const hole = action === 'install' && !process.env.DIBS_ALLOW_UNPATCHED && unpatched();
  if (hole) die(`${hole}. The service would run on that Node (${process.execPath}): put a fixed one first on your PATH and run this again.`);
  if (action === 'install' || action === 'remove') logChange(`service ${action}`, { services: kinds });
  if (action === 'install') { try { kinds.forEach(k => install(k)); } catch (e) { die(e.message); } }
  else if (action === 'remove') kinds.forEach(k => remove(k));
  else die('dibs service install|remove|status [serve] [worker] [throttle] [web] [relay]');
}
